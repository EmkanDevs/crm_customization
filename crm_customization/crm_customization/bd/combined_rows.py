# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

"""Old Task Registered rows and new BD stage Tasks as one list.

The Registration and Qualification report and the ALESSA Management BD
dashboard both read this list, so they always show the same work.
"""

import json
from collections import Counter

from crm_customization.crm_customization.bd import stage_rules as rules
from crm_customization.crm_customization.bd.report_rows import (
	can_read_stages,
	get_stage_rows,
	old_task_details,
	stage_key,
	with_owner_names,
)
from crm_customization.crm_customization.page.alessa_management_bd.alessa_bd_common import (
	PIPELINE_CATEGORIES,
	apply_filters,
	build_canonical_rows,
	derive_opportunity_stage,
	norm_lower,
	parse_date,
)

NEW = "New"
OLD = "Old"

# The furthest stage of a record wins.
_PIPELINE_ORDER = tuple(reversed(PIPELINE_CATEGORIES))
_POSITIVE = {status.lower() for status in (*rules.POSITIVE, "Registered")}


def get_combined_rows(filters: dict) -> list[dict]:
	"""New rows first, then the old rows that have no new row for the same work.

	The old and new rows are matched before the filters, so a filter cannot
	bring back an old row that a new Task replaced.
	"""
	company, client = filters.get("subsidiary_company"), filters.get("customer")
	new_rows = get_stage_rows(company, client) if can_read_stages() else []
	old_rows = build_canonical_rows({"subsidiary_company": company, "customer": client})
	rows = new_rows + _without_replaced(old_rows, new_rows)

	_set_results(rows)
	_set_records(rows)
	return _apply_filters(rows, filters)


def pair(row):
	"""A company registers with a client once."""
	return row["subsidiary_company"], row["client"]


def is_won(status) -> bool:
	return norm_lower(status) in _POSITIVE


def is_open(row) -> bool:
	"""Old rows without a status are still open work."""
	return row["status"] not in rules.CLOSED


def _without_replaced(old_rows, new_rows):
	"""Drop old rows entered again as new BD Tasks, so nothing is counted twice.

	A stage can repeat, so one new row replaces one old row, the first one entered.
	A company registers with a client only once, so that row replaces all of them.
	"""
	unused = Counter(stage_key(*pair(row), row["raw_stage"], row["gbs"]) for row in new_rows)
	details = old_task_details([row["source_name"] for row in old_rows])
	old_rows = [{**row, **details[row["source_name"]]} for row in old_rows]

	kept = []
	for row in sorted(old_rows, key=lambda row: row["task_id"] or ""):
		key = stage_key(*pair(row), row["raw_stage"], row["gbs"])
		if key and unused[key]:
			if row["raw_stage"] != rules.REGISTRATION:
				unused[key] -= 1
			continue
		kept.append(_old_row(row))
	return with_owner_names(kept)


def _old_row(row):
	dates = [row["date_received"], row["request_raised_date"], row["submission_date"]]
	return {
		**row,
		"source": OLD,
		"status": row["pq_status"],
		"assigned_to": row["owner"] or "",
		"target_date": row["expected_completion_date"],
		"last_follow_up": _last_follow_up(row["follow_ups"]),
		"activity_date": max((date for date in dates if date), default=None),
	}


def _last_follow_up(follow_ups):
	"""Old follow-ups are a JSON list. A broken one must not stop the whole page."""
	try:
		entries = json.loads(follow_ups or "[]") or []
	except ValueError:
		return None
	dates = [parse_date(entry.get("follow_up_date")) for entry in entries if isinstance(entry, dict)]
	return max((date for date in dates if date), default=None)


def _set_results(rows):
	"""Set the registration and PQ result of each row. None: the row says nothing about it.

	`status` of an old row is the result of its own stage. So on a Registration
	or an RFQ row it must not count as a PQ result.
	"""
	registered = {pair(row) for row in rows if row["source"] == NEW and row["raw_stage"] == rules.REGISTRATION}
	for row in rows:
		stage, status = row["raw_stage"], row["status"]
		is_pq = stage in (rules.PREQUALIFICATION, rules.PQ_PROJECT)
		if row["source"] == NEW:
			row["reg_result"] = status if stage == rules.REGISTRATION else None
			row["pq_result"] = status if is_pq else None
			continue

		row["pq_result"] = status if is_pq or not stage else None
		row["reg_result"] = row["registration_status"]
		if stage == rules.REGISTRATION and (is_won(status) or not row["reg_result"]):
			row["reg_result"] = status
		row["opportunity_stage"] = derive_opportunity_stage(
			{"raw_stage": stage, "pq_status": row["pq_result"], "registration_status": row["reg_result"]}
		)
		if pair(row) in registered:
			# The new Registration Task holds the real result.
			row["reg_result"] = None


def _set_records(rows):
	"""One record is one Business Request, or one company and client without a request."""
	stages = {}
	for row in rows:
		has_pair = row["subsidiary_company"] and row["client"]
		row["record"] = row["business_request"] or (pair(row) if has_pair else row["source_name"])
		stages.setdefault(row["record"], set()).add(row["opportunity_stage"])
	for row in rows:
		row["record_stage"] = next(stage for stage in _PIPELINE_ORDER if stage in stages[row["record"]])


def _apply_filters(rows, filters):
	stage = filters.get("opportunity_stage")
	stage = stage if stage in PIPELINE_CATEGORIES else None
	category = filters.get("client_category")
	views = [
		{
			**row,
			"registration_status": row["reg_result"],
			"pq_status": row["pq_result"],
			"row": row,
		}
		for row in rows
		if (not stage or row["record_stage"] == stage) and (not category or row["client_category"] == category)
	]
	others = {key: value for key, value in filters.items() if key != "opportunity_stage"}
	return [view["row"] for view in apply_filters(views, others)]
