# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

"""Server methods for the BD GBS and BD Tasks tabs."""

import frappe
from frappe import _
from frappe.utils import cint, getdate

from crm_customization.crm_customization.bd import api
from crm_customization.crm_customization.bd import stage_rules as rules
from crm_customization.crm_customization.bd.access import check_can_be_assigned
from crm_customization.crm_customization.bd.gbs_projects import get_project_links
from crm_customization.crm_customization.bd.stage_queries import (
	check_not_changed,
	get_follow_ups,
	get_stage_task,
	get_stages,
	is_overdue,
	names_of,
	stage_numbers,
)

SUB_TASK = "Sub-task"
SUB_TASK_STATUSES = ("Open", "Working", "Pending Review", "Completed", "Cancelled")
SUB_TASK_CLOSED = ("Completed", "Cancelled")
PROJECT_FIELDS = (
	"project_name",
	"bid_submitted_on",
	"award_status",
	"contract_value",
	"source",
	"main_contractor",
)


@frappe.whitelist(methods=["GET", "POST"])
def get_gbs_page(name: str) -> dict:
	"""One package with its stages and follow-ups."""
	package = frappe.get_doc("BD GBS", name)
	package.check_permission("read")
	stages = get_stages({"bd_gbs": name})
	return {
		"package": package.as_dict(),
		"registration": _registration_of(package.registration),
		"packages": [
			{
				"name": name,
				"gbs": package.gbs,
				"category": package.category,
				"assigned_to": package.assigned_to,
				"assigned_to_name": frappe.db.get_value("User", package.assigned_to, "full_name"),
				"stages": stages,
			}
		],
		"follow_ups": get_follow_ups(stages),
		"project_links": get_project_links(package),
		"can_write": package.has_permission("write"),
	}


@frappe.whitelist(methods=["POST"])
def save_gbs(name: str, modified: str, gbs: str, assigned_to: str | None = None) -> None:
	package = frappe.get_doc("BD GBS", name)
	check_not_changed(package, modified)
	package.update({"gbs": gbs, "assigned_to": assigned_to or None})
	package.save()


@frappe.whitelist(methods=["GET", "POST"])
def get_task_list(
	subsidiary: str | None = None,
	client: str | None = None,
	mine: int | str = 0,
	stage: str | None = None,
	state: str | None = None,
) -> list[dict]:
	"""BD Tasks and sub-tasks: overdue first, then open, then by expected date."""
	scope = {"subsidiary_company": subsidiary, "client": client}
	scope = {key: value for key, value in scope.items() if value}
	registrations = {
		row.name: row
		for row in frappe.get_list(
			"BD Registration", scope, ["name", "client", "subsidiary_company"], limit_page_length=0
		)
	}
	rows = frappe.get_list("Task", _task_filters(scope, registrations, mine, stage), _LIST_FIELDS, limit_page_length=0)
	users = names_of("User", "full_name", [row.bd_assignee for row in rows])
	numbers = stage_numbers([row.bd_gbs for row in rows])
	for row in rows:
		_describe(row)
		row.attempt = numbers.get(row.name)
		row.client = registrations.get(row.bd_registration, {}).get("client")
		row.assignee_name = users.get(row.bd_assignee) or row.bd_assignee

	if state:
		rows = [row for row in rows if state == "Overdue" and row.overdue or state == row.state]
	return sorted(
		rows, key=lambda row: (not row.overdue, row.state != "Open", str(row.exp_end_date or "9999"), row.name)
	)


@frappe.whitelist(methods=["GET", "POST"])
def get_task_page(name: str) -> dict:
	"""The full page of one stage Task or sub-task."""
	doc = frappe.get_doc("Task", name)
	doc.check_permission("read")
	if doc.type != rules.BD_TASK_TYPE:
		frappe.throw(_("{0} is not a BD Task.").format(name))

	page = {
		"registration": _registration_of(doc.bd_registration),
		"package": frappe.db.get_value("BD GBS", doc.bd_gbs, ["name", "gbs"], as_dict=True),
	}
	if doc.parent_task:
		return {**page, "task": _sub_task(doc)}

	task = api.get_stage(name)
	task["overdue"] = is_overdue(doc)
	task["attempt"] = stage_numbers([doc.bd_gbs]).get(name)
	return {
		**page,
		"task": task,
		"follow_ups": get_follow_ups([doc]),
		"projects": [{"name": row.name, **{f: row.get(f) for f in PROJECT_FIELDS}} for row in doc.bd_projects],
		"sub_tasks": _get_sub_tasks(name),
	}


@frappe.whitelist(methods=["POST"])
def create_sub_task(parent: str, subject: str, assigned_to: str, expected_completion_date: str | None = None) -> str:
	"""Give a part of a stage to another person."""
	stage = get_stage_task(parent, "write")
	check_can_be_assigned(assigned_to)
	return (
		frappe.get_doc(
			{
				"doctype": "Task",
				"type": rules.BD_TASK_TYPE,
				"parent_task": stage.name,
				"subject": subject,
				"bd_assignee": assigned_to,
				"exp_end_date": expected_completion_date or None,
			}
		)
		.insert()
		.name
	)


@frappe.whitelist(methods=["POST"])
def save_sub_task(name: str, modified: str, status: str, exp_end_date: str | None = None) -> None:
	task = frappe.get_doc("Task", name)
	if task.type != rules.BD_TASK_TYPE or not task.parent_task:
		frappe.throw(_("{0} is not a BD sub-task.").format(name))
	if status not in SUB_TASK_STATUSES:
		frappe.throw(_("Select a valid Status."))
	check_not_changed(task, modified)
	task.update({"status": _saved_status(status), "exp_end_date": exp_end_date or None})
	task.save()


@frappe.whitelist(methods=["POST"])
def save_project(task: str, modified: str, values: dict | str, row: str | None = None) -> None:
	"""Add a project to an RFQ Invitation, or change the one named `row`."""
	stage = get_stage_task(task, "write")
	check_not_changed(stage, modified)
	project = _project_row(stage, row) if row else stage.append("bd_projects", {})
	values = frappe.parse_json(values)
	project.update({fieldname: values.get(fieldname) or None for fieldname in PROJECT_FIELDS})
	stage.save()


@frappe.whitelist(methods=["POST"])
def delete_project(task: str, modified: str, row: str) -> None:
	stage = get_stage_task(task, "write")
	check_not_changed(stage, modified)
	stage.remove(_project_row(stage, row))
	stage.save()


_LIST_FIELDS = [
	"name",
	"subject",
	"status",
	"parent_task",
	"bd_assignee",
	"exp_end_date",
	"bd_stage",
	"bd_status",
	"bd_registration",
	"bd_gbs",
]


def _task_filters(scope, registrations, mine, stage):
	filters = {"type": rules.BD_TASK_TYPE}
	if scope:
		filters["bd_registration"] = ("in", list(registrations) or [""])
	if cint(mine):
		# On a stage this is always the BD Owner.
		filters["bd_assignee"] = frappe.session.user
	if stage == SUB_TASK:
		filters["parent_task"] = ("is", "set")
	elif stage:
		filters["bd_stage"] = stage
	return filters


def _describe(row):
	"""Add the shown status, the state (Open or Closed) and overdue."""
	if row.parent_task:
		is_open = row.status not in SUB_TASK_CLOSED
		row.shown_status = _sub_task_status(row.status)
		row.overdue = _is_late(row, is_open)
	else:
		is_open = row.bd_status in rules.OPEN
		row.shown_status = row.bd_status
		row.overdue = is_overdue(row)
	row.state = "Open" if is_open else "Closed"
	return row


def _saved_status(status):
	"""productivity_next replaces ERPNext's Working option on Task with In-Progress."""
	options = frappe.get_meta("Task").get_options("status").split("\n")
	return "In-Progress" if status == "Working" and status not in options else status


def _sub_task_status(status):
	"""productivity_next renames Open by its dates: Unplanned, Scheduled or Overdue."""
	status = "Working" if status == "In-Progress" else status
	return status if status in SUB_TASK_STATUSES else "Open"


def _is_late(row, is_open):
	return bool(is_open and row.exp_end_date and getdate(row.exp_end_date) < getdate())


def _registration_of(name):
	return frappe.db.get_value(
		"BD Registration", name, ["name", "client", "subsidiary_company"], as_dict=True
	)


def _sub_task(doc):
	parent = frappe.db.get_value("Task", doc.parent_task, ["subject", "bd_owner"], as_dict=True)
	return {
		"name": doc.name,
		"modified": doc.modified,
		"subject": doc.subject,
		"status": _sub_task_status(doc.status),
		"exp_end_date": doc.exp_end_date,
		"parent_task": doc.parent_task,
		"parent_subject": parent.subject,
		"owner_name": frappe.db.get_value("User", parent.bd_owner, "full_name"),
		"assignee_name": frappe.db.get_value("User", doc.bd_assignee, "full_name") or doc.bd_assignee,
		"overdue": _is_late(doc, doc.status not in SUB_TASK_CLOSED),
		"can_write": doc.has_permission("write"),
	}


def _get_sub_tasks(parent):
	rows = frappe.get_list(
		"Task",
		{"type": rules.BD_TASK_TYPE, "parent_task": parent},
		_LIST_FIELDS,
		order_by="creation asc",
		limit_page_length=0,
	)
	users = names_of("User", "full_name", [row.bd_assignee for row in rows])
	for row in rows:
		_describe(row)
		row.assignee_name = users.get(row.bd_assignee) or row.bd_assignee
	return rows


def _project_row(stage, name):
	row = next((row for row in stage.bd_projects if row.name == name), None)
	if not row:
		frappe.throw(_("This project no longer exists. Refresh and try again."))
	return row
