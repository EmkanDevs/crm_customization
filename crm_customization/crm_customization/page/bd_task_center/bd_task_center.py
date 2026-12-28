# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

"""Server methods for the BD Task Center page.

A BD Task is one row of the `task_registered` table on Subsidairy Company
(child DocType "Subsidairy Company Task Register"). Rows are identified by
their Serial Number (BD-Task-00001), because the row `name` changes when the
BD Control Center re-creates rows (for example after an Excel upload).
"""

import json

import frappe
from frappe import _
from frappe.utils import getdate, nowdate

PARENT_DOCTYPE = "Subsidairy Company"
CHILD_DOCTYPE = "Subsidairy Company Task Register"
PARENTFIELD = "task_registered"

# Keep in step with BD_TASK_STAGE_PROGRESS in bd_cc_sections/bd_task_fields.js.
STAGE_PROGRESS = {
	"Registration": 25,
	"Prequalification": 50,
	"PQ Project": 75,
	"RFQ Invitation": 100,
}

# Statuses that end a task, so it can no longer be overdue.
CLOSED_STATUSES = ("Completed", "Qualified", "Not Qualified", "Rejected", "Cancelled")

# Fields the page may change. Everything else on the row is left alone.
EDITABLE_FIELDS = (
	"client", "bd_task", "category", "vendor_no", "status", "reason", "expires_on",
	"stage", "service_in_sap", "gbs", "p_q", "pq_project", "project_name",
	"registration_status", "reg", "bd_task_reference", "request_raised_date",
	"date_received", "assigned_to", "expected_completion_date", "submission_date",
	"follow_ups",
)

LIST_FIELDS = (
	"name", "parent", "idx", "serial_number", "client", "bd_task", "status", "stage",
	"assigned_to", "expected_completion_date", "request_raised_date", "category",
	"bd_task_reference", "project_name",
)


def _permitted_subsidiaries():
	"""Subsidiary Companies the user can read, with their display fields."""
	return frappe.get_list(
		PARENT_DOCTYPE,
		fields=["name", "subsidairy_company", "company_abb"],
		order_by="subsidairy_company asc",
		limit_page_length=0,
	)


def _decorate(row, today):
	row["progress"] = STAGE_PROGRESS.get(row.get("stage"), 0)
	due = row.get("expected_completion_date")
	row["overdue"] = bool(due and getdate(due) < today and row.get("status") not in CLOSED_STATUSES)
	return row


@frappe.whitelist()
def get_bd_tasks(assigned_to=None, from_date=None, to_date=None, due_by=None):
	"""All BD Tasks the user can see, flat, with subsidiary and client names.

	The page groups them into Subsidiary -> Client -> BD Task and counts them,
	so one call is enough for the tree and the summary cards.
	"""
	subsidiaries = _permitted_subsidiaries()
	if not subsidiaries:
		return {"subsidiaries": [], "tasks": []}

	filters = [
		["parenttype", "=", PARENT_DOCTYPE],
		["parentfield", "=", PARENTFIELD],
		["parent", "in", [s.name for s in subsidiaries]],
	]
	if assigned_to:
		filters.append(["assigned_to", "=", assigned_to])
	# Frappe compares a blank date as a very old date, so "<=" would match
	# tasks with no date at all. Require the date whenever it is filtered on.
	if from_date or to_date:
		filters.append(["request_raised_date", "is", "set"])
	if from_date:
		filters.append(["request_raised_date", ">=", from_date])
	if to_date:
		filters.append(["request_raised_date", "<=", to_date])
	if due_by:
		filters.append(["expected_completion_date", "is", "set"])
		filters.append(["expected_completion_date", "<=", due_by])

	# Access is already checked through the parent list above.
	tasks = frappe.get_all(
		CHILD_DOCTYPE,
		filters=filters,
		fields=list(LIST_FIELDS),
		order_by="parent asc, idx asc",
		limit_page_length=0,
	)

	clients = {t.client for t in tasks if t.client}
	customer_names = {}
	if clients:
		customer_names = dict(
			frappe.get_all(
				"Customer",
				filters={"name": ("in", list(clients))},
				fields=["name", "customer_name"],
				as_list=True,
			)
		)

	today = getdate(nowdate())
	for t in tasks:
		t["client_name"] = customer_names.get(t.client) or t.client or ""
		_decorate(t, today)

	return {"subsidiaries": subsidiaries, "tasks": tasks}


def _find_row(serial_number):
	"""Return (parent_doc, row) for a Serial Number, checking read access."""
	if not serial_number:
		frappe.throw(_("Serial Number is required."))
	parent = frappe.db.get_value(
		CHILD_DOCTYPE,
		{"serial_number": serial_number, "parenttype": PARENT_DOCTYPE, "parentfield": PARENTFIELD},
		"parent",
	)
	if not parent:
		frappe.throw(_("BD Task {0} was not found. It may have been deleted.").format(serial_number))
	doc = frappe.get_doc(PARENT_DOCTYPE, parent)
	doc.check_permission("read")
	row = next((r for r in doc.get(PARENTFIELD) if r.serial_number == serial_number), None)
	if not row:
		frappe.throw(_("BD Task {0} was not found. It may have been deleted.").format(serial_number))
	return doc, row


def _row_payload(doc, row):
	data = row.as_dict()
	data["subsidiary_company"] = doc.name
	data["subsidiary_label"] = doc.get("subsidairy_company") or doc.name
	data["client_name"] = (
		frappe.db.get_value("Customer", row.client, "customer_name") if row.client else ""
	) or row.client or ""
	# Old BD tasks are read only. SubsidairyCompany.check_tasks_not_changed blocks the save.
	data["can_write"] = False
	return _decorate(data, getdate(nowdate()))


@frappe.whitelist()
def get_bd_task(serial_number):
	doc, row = _find_row(serial_number)
	return _row_payload(doc, row)


@frappe.whitelist()
def save_bd_task(serial_number, changes):
	"""Save changed fields of one BD Task.

	Only the fields in `changes` are written, so edits other people made to
	other fields or other rows since the page loaded are kept. The whole
	Subsidiary Company is saved, which runs its normal validation.
	"""
	if isinstance(changes, str):
		changes = json.loads(changes or "{}")
	changes = {k: v for k, v in (changes or {}).items() if k in EDITABLE_FIELDS}

	doc, row = _find_row(serial_number)
	doc.check_permission("write")

	if changes:
		for fieldname, value in changes.items():
			row.set(fieldname, value if value not in ("", None) else None)
		doc.save()

	return _row_payload(doc, row)
