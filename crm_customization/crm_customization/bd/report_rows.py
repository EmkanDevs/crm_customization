# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

"""BD stage Tasks as rows, for the Registration and Qualification report and the BD dashboards.

The rows have the same keys as the old Task Registered rows from
`alessa_bd_common`, so `combined_rows` treats both in the same way.
"""

import frappe

from crm_customization.crm_customization.bd import stage_rules as rules
from crm_customization.crm_customization.bd.stage_queries import names_of
from crm_customization.crm_customization.page.alessa_management_bd.alessa_bd_common import normalize_priority

NOT_STARTED = "Not Started"

# {stage: (label while open, label when completed)}, the same labels as old rows.
PIPELINE_LABELS = {
	rules.REGISTRATION: ("Registration", "Registered"),
	rules.PREQUALIFICATION: ("PQ", "Qualified"),
	rules.PQ_PROJECT: ("PQ", "Qualified"),
}


def can_read_stages() -> bool:
	return all(frappe.has_permission(doctype, "read") for doctype in ("Task", "BD Registration", "BD GBS"))


def get_stage_rows(company: str | None = None, client: str | None = None) -> list[dict]:
	"""One row for each stage Task the user may see."""
	registrations = _registrations(company, client)
	if not registrations:
		return []

	stages = frappe.get_list(
		"Task",
		filters={
			"type": rules.BD_TASK_TYPE,
			"parent_task": ("is", "not set"),
			"bd_registration": ("in", list(registrations)),
		},
		fields=[
			"name", "subject", "bd_registration", "bd_gbs", "bd_stage", "bd_status", "bd_owner",
			"bd_category", "bd_completed_on", "bd_is_achievement", "bd_request_raised_date",
			"exp_start_date", "exp_end_date", "bd_submission_date", "bd_expires_on", "bd_rfq_received_on",
		],
		order_by="creation asc, name asc",
		limit_page_length=0,
	)
	packages = _by_name("BD GBS", ["gbs", "category"], [row.bd_gbs for row in stages])
	follow_ups = _last_follow_ups([row.name for row in stages])
	requests = _by_name(
		"Business Request", ["request_date", *_priority_field()], [row.bd_task_reference for row in registrations.values()]
	)
	rows = [
		_to_row(
			stage,
			registrations[stage.bd_registration],
			packages.get(stage.bd_gbs) or frappe._dict(),
			requests,
			follow_ups.get(stage.name),
		)
		for stage in stages
	]
	return with_owner_names(rows)


def old_task_details(names: list[str]) -> dict[str, dict]:
	"""{row name: values of an old task that the shared dataset does not carry}."""
	# Access is already checked: the names come from the permitted rows.
	rows = frappe.get_all(
		"Subsidairy Company Task Register",
		{"name": ("in", names or [""])},
		[
			"name", "serial_number as task_id", "gbs", "assigned_to as owner", "request_raised_date", "date_received",
			"expected_completion_date", "submission_date", "expires_on", "follow_ups",
		],
	)
	return {row.pop("name"): row for row in rows}


def with_owner_names(rows: list[dict]) -> list[dict]:
	names = names_of("User", "full_name", [row["owner"] for row in rows])
	return [{**row, "owner_name": names.get(row["owner"]) or row["owner"]} for row in rows]


def stage_key(company, client, stage, gbs):
	"""Identifies one piece of work in both old and new data. None: it cannot be matched."""
	gbs = (gbs or "").strip().lower()
	if not (company and client and stage):
		return None
	if stage == rules.REGISTRATION:
		return company, client, stage
	return (company, client, stage, gbs) if gbs else None


def _registrations(company, client):
	filters = {}
	if company:
		filters["subsidiary_company"] = company
	if client:
		filters["client"] = client
	fields = ["name", "subsidiary_company", "client", "vendor_no", "bd_task_reference"]
	rows = frappe.get_list("BD Registration", filters=filters, fields=fields, limit_page_length=0)
	return {row.name: row for row in rows}


def _by_name(doctype, fields, names):
	names = list({name for name in names if name})
	if not names:
		return {}
	# Access is already checked: these belong to the permitted Tasks.
	return {row.name: row for row in frappe.get_all(doctype, {"name": ("in", names)}, ["name", *fields])}


def _priority_field():
	"""Priority was added on the site itself, so another site may not have it."""
	return ["custom__priority"] if frappe.get_meta("Business Request").has_field("custom__priority") else []


def _last_follow_ups(stages):
	"""{Task: date of its last follow-up}"""
	if not stages:
		return {}
	# Access is already checked: these are rows of the permitted Tasks.
	rows = frappe.get_all(
		"BD Follow-up",
		filters={"parenttype": "Task", "parent": ("in", stages), "follow_up_date": ("is", "set")},
		fields=["parent", "follow_up_date"],
		order_by="follow_up_date asc",
	)
	return {row.parent: row.follow_up_date for row in rows}


def _to_row(stage, registration, package, requests, last_follow_up):
	is_registration = stage.bd_stage == rules.REGISTRATION
	is_rfq = stage.bd_stage == rules.RFQ_INVITATION
	won_on = stage.bd_completed_on if stage.bd_is_achievement else None
	request = requests.get(registration.bd_task_reference)
	return {
		"source": "New",
		"source_name": stage.name,
		"task_id": stage.name,
		"subsidiary_company": registration.subsidiary_company,
		"client": registration.client,
		"vendor_no": registration.vendor_no or "",
		"business_request": registration.bd_task_reference,
		"request_date": request.request_date if request else None,
		"scope": stage.subject,
		"gbs": package.gbs,
		"gbs_id": stage.bd_gbs,
		"raw_stage": stage.bd_stage,
		"status": stage.bd_status,
		"assigned_to": stage.bd_owner,
		"owner": stage.bd_owner,
		"registration_flag": "Yes" if is_registration else "",
		"registration_status": stage.bd_status if is_registration else "",
		"pq_flag": "Yes" if stage.bd_stage == rules.PREQUALIFICATION else "",
		"pq_project_flag": "Yes" if stage.bd_stage == rules.PQ_PROJECT else "",
		"pq_status": "" if is_registration else stage.bd_status,
		"client_category": package.category or "",
		# Only the first Prequalification has it, so a GBS is counted once.
		"counted_category": stage.bd_category or "",
		"opportunity_stage": _pipeline_label(stage),
		"completed_on": won_on,
		"registration_approval_date": won_on if is_registration else None,
		"pq_approval_date": None if is_registration or is_rfq else won_on,
		"rfq_received_date": (stage.bd_rfq_received_on or stage.exp_start_date) if is_rfq else None,
		"activity_date": won_on or stage.bd_submission_date or stage.exp_start_date,
		"target_date": stage.exp_end_date,
		"last_follow_up": last_follow_up,
		"priority": normalize_priority(request.get("custom__priority")) if request else "",
		# A BD Task has no such field.
		"next_action": "",
		"request_raised_date": stage.bd_request_raised_date,
		"date_received": stage.exp_start_date,
		"expected_completion_date": stage.exp_end_date,
		"submission_date": stage.bd_submission_date,
		"expires_on": stage.bd_expires_on,
	}


def _pipeline_label(stage):
	if stage.bd_stage == rules.RFQ_INVITATION:
		return "RFQ"
	while_open, completed = PIPELINE_LABELS.get(stage.bd_stage, (NOT_STARTED, NOT_STARTED))
	if stage.bd_status in rules.POSITIVE:
		return completed
	if stage.bd_status in rules.NEGATIVE or stage.bd_status == NOT_STARTED:
		return NOT_STARTED
	return while_open
