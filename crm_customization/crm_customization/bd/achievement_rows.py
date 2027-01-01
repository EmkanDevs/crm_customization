# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

"""Achievements from both sources: successful BD Tasks, and BD Achievements records typed in by hand."""

from collections import defaultdict

import frappe
from frappe.utils import getdate

from crm_customization.crm_customization.bd import stage_rules as rules
from crm_customization.crm_customization.bd.report_rows import can_read_stages
from crm_customization.crm_customization.bd.stage_queries import names_of

TASK = "Task"
MANUAL = "Manual"


def get_achievements() -> list[dict]:
	"""Every achievement the user may see, newest first. The same work is there once."""
	reads_tasks = can_read_stages()
	tasks = get_task_achievements() if reads_tasks else []
	# Without access to either source, the read of the records raises the permission error.
	manual = _manual_achievements() if frappe.has_permission("BD Achievements") or not reads_tasks else []
	rows = tasks + _without_replaced(manual, tasks)
	return sorted(rows, key=lambda row: str(row.date or ""), reverse=True)


def get_task_achievements(company: str | None = None, client: str | None = None) -> list[dict]:
	"""Each Completed or Qualified stage once. Sub-tasks have no stage, so they never count."""
	filters = {key: value for key, value in (("subsidiary_company", company), ("client", client)) if value}
	registrations = {
		row.name: row
		for row in frappe.get_list(
			"BD Registration", filters, ["name", "subsidiary_company", "client", "vendor_no"], limit_page_length=0
		)
	}
	if not registrations:
		return []

	stages = frappe.get_list(
		"Task",
		filters={
			"type": rules.BD_TASK_TYPE,
			"parent_task": ("is", "not set"),
			"bd_stage": ("in", rules.STAGES),
			"bd_status": ("in", rules.POSITIVE),
			"bd_registration": ("in", list(registrations)),
		},
		fields=["name", "subject", "bd_stage", "bd_owner", "bd_completed_on", "bd_registration"],
		order_by="creation asc, name asc",
		limit_page_length=0,
	)
	owners = names_of("User", "full_name", [stage.bd_owner for stage in stages])
	return [_task_row(stage, registrations[stage.bd_registration], owners) for stage in stages]


def section_of(text: str | None) -> str:
	"""The stage a typed section means. Another section keeps its own name."""
	section = (text or "").strip()
	lower = section.lower()
	if "rfq" in lower:
		return rules.RFQ_INVITATION
	if "project" in lower:
		return rules.PQ_PROJECT
	if "pq" in lower or "qualif" in lower:
		return rules.PREQUALIFICATION
	if "regist" in lower:
		return rules.REGISTRATION
	return section


def same_work_key(row):
	"""Identifies one piece of work in both sources. None: it cannot be matched."""
	if not (row.company and row.client and row.sections and row.date):
		return None
	date = getdate(row.date)
	return row.company, row.client, row.sections, date.year, date.month


def _without_replaced(manual, tasks):
	"""Drop records that have a Task, so nothing is counted twice.

	The same stage can succeed twice in a month, so one Task replaces one record.
	"""
	unused = defaultdict(list)
	for task in tasks:
		unused[same_work_key(task)].append(task)

	kept = []
	for row in manual:
		key = same_work_key(row)
		if not key or not unused[key]:
			kept.append(row)
			continue
		task = unused[key].pop(0)
		# A Task has no sector, so keep what was typed in.
		task.sectors = row.sectors
		task.vendor_no = task.vendor_no or row.vendor_no
	return kept


def _task_row(stage, registration, owners):
	date = getdate(stage.bd_completed_on) if stage.bd_completed_on else None
	return frappe._dict(
		name=stage.name,
		source=TASK,
		company=registration.subsidiary_company,
		client=registration.client,
		vendor_no=registration.vendor_no or "",
		sections=stage.bd_stage,
		achievement=stage.subject,
		owner=stage.bd_owner,
		owner_name=owners.get(stage.bd_owner) or stage.bd_owner,
		sectors=[],
		date=date,
		year=str(date.year) if date else "",
		month=date.strftime("%B") if date else "",
		quarter=f"Q{(date.month + 2) // 3}" if date else "",
	)


def _manual_achievements():
	rows = frappe.get_list(
		"BD Achievements",
		fields=[
			"name", "company", "year", "client", "date", "month", "quarter", "sections", "vendor_no", "achievement",
		],
		order_by="date asc, name asc",
		limit_page_length=0,
	)
	sectors = _sectors([row.name for row in rows])
	for row in rows:
		row.update(
			source=MANUAL,
			sections=section_of(row.sections),
			sectors=sectors[row.name],
			# The person who typed the record is not always the one who did the work.
			owner="",
			owner_name="",
		)
	return rows


def _sectors(names):
	sectors = defaultdict(list)
	if not names:
		return sectors
	# Access is already checked: these are rows of the permitted records.
	for row in frappe.get_all(
		"Multiselect Sector",
		filters={"parent": ("in", names), "parenttype": "BD Achievements"},
		fields=["parent", "sector"],
		order_by="parent asc, idx asc",
	):
		if row.sector:
			sectors[row.parent].append(row.sector)
	return sectors
