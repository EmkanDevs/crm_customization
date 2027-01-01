# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

"""Server methods for the BD Task Center page. The page only shows tasks.

It lists the same work as the Registration and Qualification report: the new BD
stage Tasks, and the old rows of Subsidairy Company that no new Task replaced.
A new task is opened with `bd.task_api.get_task_page`. An old one is found by its
Serial Number (BD-Task-00001), because the row `name` can change.
"""

import json

import frappe
from frappe import _
from frappe.utils import getdate

from crm_customization.crm_customization.bd import stage_rules as rules
from crm_customization.crm_customization.bd.combined_rows import NEW, get_combined_rows, is_open, is_won
from crm_customization.crm_customization.bd.report_rows import can_read_stages
from crm_customization.crm_customization.bd.stage_queries import names_of, stage_numbers
from crm_customization.crm_customization.bd.task_api import SUB_TASK_CLOSED, sub_task_status

PARENT_DOCTYPE = "Subsidairy Company"
CHILD_DOCTYPE = "Subsidairy Company Task Register"
SUB = "Sub"


@frappe.whitelist(methods=["GET", "POST"])
def get_bd_tasks() -> dict:
	"""Every BD task the user may see, as one flat list. The page groups, filters and counts it.

	Sub-tasks are in the list with `kind` Sub. They are given-out work, so the
	page never adds them to the totals.
	"""
	subsidiaries = {row.name: row for row in _permitted_subsidiaries()}
	rows = [
		row for row in get_combined_rows({}) if row["source"] == NEW or row["subsidiary_company"] in subsidiaries
	]
	numbers = stage_numbers([row["gbs_id"] for row in rows if row["source"] == NEW])
	tasks = [_stage_item(row, numbers.get(row["task_id"])) for row in rows]
	tasks += _sub_task_items({row["task_id"]: row for row in rows if row["source"] == NEW})

	clients = names_of("Customer", "customer_name", [task["client"] for task in tasks])
	for task in tasks:
		company = subsidiaries.get(task["subsidiary"])
		task["subsidiary_name"] = company.subsidairy_company if company else task["subsidiary"]
		task["client_name"] = clients.get(task["client"]) or task["client"] or ""
	return {
		"tasks": tasks,
		"message": ""
		if can_read_stages()
		else _("New BD Tasks are not shown, because you do not have access to them."),
	}


@frappe.whitelist(methods=["GET", "POST"])
def get_bd_task(serial_number: str) -> dict:
	"""One old task with all its values."""
	doc, row = _find_row(serial_number)
	users = names_of("User", "full_name", [row.assigned_to])
	return {
		**row.as_dict(),
		"follow_ups": _follow_ups(row.follow_ups),
		"subsidiary_company": doc.name,
		"subsidiary_name": doc.get("subsidairy_company") or doc.name,
		"client_name": names_of("Customer", "customer_name", [row.client]).get(row.client) or row.client or "",
		"owner_name": users.get(row.assigned_to) or row.assigned_to or "",
		"overdue": _is_late(is_open({"status": row.status}), row.expected_completion_date),
		# Old tasks are read only. SubsidairyCompany.check_tasks_not_changed blocks the save.
		"can_write": False,
	}


def _permitted_subsidiaries():
	return frappe.get_list(PARENT_DOCTYPE, fields=["name", "subsidairy_company"], limit_page_length=0)


def _stage_item(row, number):
	open_work = is_open(row)
	return {
		"id": row["task_id"],
		"kind": row["source"],
		"title": row["scope"] or row["raw_stage"] or _("Untitled task"),
		"number": number,
		"subsidiary": row["subsidiary_company"],
		"client": row["client"],
		"gbs": row["gbs"] or "",
		"stage": row["raw_stage"] or "",
		"status": row["status"] or "",
		"outcome": _outcome(open_work, row["status"]),
		"owner": row["owner"] or "",
		"owner_name": row["owner_name"] or "",
		"requested_on": row["request_raised_date"] or row["date_received"],
		"due_on": row["target_date"],
		"overdue": _is_late(open_work, row["target_date"]),
	}


def _sub_task_items(stages):
	"""A helper sees a sub-task also when the stage belongs to someone else."""
	if not can_read_stages():
		return []
	rows = frappe.get_list(
		"Task",
		filters={"type": rules.BD_TASK_TYPE, "parent_task": ("is", "set")},
		fields=[
			"name", "subject", "status", "parent_task", "bd_assignee", "exp_start_date", "exp_end_date",
			"bd_registration", "bd_gbs",
		],
		order_by="creation asc",
		limit_page_length=0,
	)
	users = names_of("User", "full_name", [row.bd_assignee for row in rows])
	packages = names_of("BD GBS", "gbs", [row.bd_gbs for row in rows])
	registrations = {
		row.name: row
		for row in frappe.get_list(
			"BD Registration",
			{"name": ("in", list({row.bd_registration for row in rows}) or [""])},
			["name", "subsidiary_company", "client"],
			limit_page_length=0,
		)
	}
	items = []
	for row in rows:
		registration = registrations.get(row.bd_registration)
		if not registration:
			continue
		open_work = row.status not in SUB_TASK_CLOSED
		items.append(
			{
				"id": row.name,
				"kind": SUB,
				"parent": row.parent_task if row.parent_task in stages else "",
				"title": row.subject,
				"subsidiary": registration.subsidiary_company,
				"client": registration.client,
				"gbs": packages.get(row.bd_gbs) or "",
				"stage": "",
				"status": sub_task_status(row.status),
				"outcome": "open" if open_work else "closed",
				"owner": row.bd_assignee or "",
				"owner_name": users.get(row.bd_assignee) or row.bd_assignee or "",
				"requested_on": row.exp_start_date,
				"due_on": row.exp_end_date,
				"overdue": _is_late(open_work, row.exp_end_date),
			}
		)
	return items


def _outcome(open_work, status):
	if open_work:
		return "open"
	return "won" if is_won(status) else "lost"


def _is_late(open_work, due):
	return bool(open_work and due and getdate(due) < getdate())


def _follow_ups(value):
	"""Old follow-ups are a JSON list. A broken one must not stop the page."""
	try:
		entries = json.loads(value or "[]") or []
	except ValueError:
		return []
	return [entry for entry in entries if isinstance(entry, dict)]


def _find_row(serial_number):
	"""Return (parent_doc, row) for a Serial Number, checking read access."""
	where = {"serial_number": serial_number, "parenttype": PARENT_DOCTYPE}
	found = frappe.db.get_value(CHILD_DOCTYPE, where, ["parent", "parentfield"], as_dict=True) if serial_number else None
	if not found:
		frappe.throw(_("BD Task {0} was not found. It may have been deleted.").format(serial_number))
	doc = frappe.get_doc(PARENT_DOCTYPE, found.parent)
	doc.check_permission("read")
	return doc, next(row for row in doc.get(found.parentfield) if row.serial_number == serial_number)
