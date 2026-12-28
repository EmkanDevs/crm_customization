# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

"""BD stage Tasks as rows of the Registration and Qualification report.

The rows have the same keys as the old Task Registered rows from
`alessa_bd_common`, so the report treats both in the same way.
"""

import frappe

from crm_customization.crm_customization.bd import stage_rules as rules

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
			"bd_category", "bd_completed_on", "bd_is_achievement",
		],
		order_by="creation asc, name asc",
		limit_page_length=0,
	)
	packages = _by_name("BD GBS", ["gbs", "category"], [row.bd_gbs for row in stages])
	requests = _by_name(
		"Business Request", ["request_date"], [row.bd_task_reference for row in registrations.values()]
	)
	return [
		_to_row(
			stage,
			registrations[stage.bd_registration],
			packages.get(stage.bd_gbs) or frappe._dict(),
			requests,
		)
		for stage in stages
	]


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


def _to_row(stage, registration, package, requests):
	is_registration = stage.bd_stage == rules.REGISTRATION
	request = requests.get(registration.bd_task_reference)
	return {
		"source": "New",
		"source_name": stage.name,
		"subsidiary_company": registration.subsidiary_company,
		"client": registration.client,
		"vendor_no": registration.vendor_no or "",
		"business_request": registration.bd_task_reference,
		"request_date": request.request_date if request else None,
		"scope": stage.subject,
		"gbs": package.gbs,
		"raw_stage": stage.bd_stage,
		"status": stage.bd_status,
		"assigned_to": stage.bd_owner,
		"registration_flag": "Yes" if is_registration else "",
		"registration_status": stage.bd_status if is_registration else "",
		"pq_flag": "Yes" if stage.bd_stage == rules.PREQUALIFICATION else "",
		"pq_project_flag": "Yes" if stage.bd_stage == rules.PQ_PROJECT else "",
		"pq_status": "" if is_registration else stage.bd_status,
		"client_category": package.category or "",
		# Only the first Prequalification has it, so a GBS is counted once.
		"counted_category": stage.bd_category or "",
		"opportunity_stage": _pipeline_label(stage),
		"completed_on": stage.bd_completed_on if stage.bd_is_achievement else None,
		"activity_date": stage.bd_completed_on,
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
