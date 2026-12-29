# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

"""Reads shared by the BD server methods."""

from collections import Counter

import frappe
from frappe import _
from frappe.utils import get_datetime, getdate

from crm_customization.crm_customization.bd import stage_rules as rules

EDITABLE_FIELDS = (
	"bd_status",
	"bd_owner",
	"bd_request_raised_date",
	"exp_start_date",
	"exp_end_date",
	"bd_submission_date",
	"bd_completed_on",
	"bd_expires_on",
	"bd_reason",
	"bd_remarks",
	"bd_project",
	"bd_rfq_no",
	"bd_rfq_received_on",
)

STAGE_FIELDS = ("name", "modified", "subject", "status", "bd_stage", "bd_gbs", "bd_is_achievement", *EDITABLE_FIELDS)


def get_stage_task(name, permission):
	task = frappe.get_doc("Task", name)
	task.check_permission(permission)
	if task.type != rules.BD_TASK_TYPE or task.parent_task:
		frappe.throw(_("{0} is not a BD stage Task.").format(name))
	return task


def get_registration_task(registration, fieldname="name"):
	"""A value of the Registration Task. A Task of another type can carry the same BD fields, for example a copy."""
	filters = {
		"type": rules.BD_TASK_TYPE,
		"parent_task": ("is", "not set"),
		"bd_registration": registration,
		"bd_stage": rules.REGISTRATION,
	}
	return frappe.db.get_value("Task", filters, fieldname)


def get_stages(filters):
	stages = frappe.get_list(
		"Task",
		filters={"type": rules.BD_TASK_TYPE, "parent_task": ("is", "not set"), **filters},
		fields=list(STAGE_FIELDS),
		order_by="creation asc, name asc",
		limit_page_length=0,
	)
	names = [row.name for row in stages]
	owners = names_of("User", "full_name", [row.bd_owner for row in stages])
	total = count_rows("BD Checklist Document", names)
	done = count_rows("BD Checklist Document", names, completed=1)

	numbers = stage_numbers([row.bd_gbs for row in stages])
	projects = names_of("Project", "project_name", [row.bd_project for row in stages])
	sub_tasks = _count_sub_tasks(names)
	for row in stages:
		row.attempt = numbers.get(row.name)
		row.owner_name = owners.get(row.bd_owner) or row.bd_owner
		row.project_name = projects.get(row.bd_project)
		row.sub_tasks = sub_tasks[row.name]
		row.overdue = is_overdue(row)
		row.checks_total = total[row.name]
		row.checks_done = done[row.name]
	return stages


def stage_numbers(packages):
	"""{Task: n}, where n counts the same stage within one GBS, oldest first."""
	packages = list({name for name in packages if name})
	if not packages:
		return {}
	# Count every stage, also those the user may not see, so the number is the same for everyone.
	rows = frappe.get_all(
		"Task",
		filters={"type": rules.BD_TASK_TYPE, "parent_task": ("is", "not set"), "bd_gbs": ("in", packages)},
		fields=["name", "bd_gbs", "bd_stage"],
		order_by="creation asc, name asc",
	)
	seen, numbers = Counter(), {}
	for row in rows:
		seen[(row.bd_gbs, row.bd_stage)] += 1
		numbers[row.name] = seen[(row.bd_gbs, row.bd_stage)]
	return numbers


def get_follow_ups(stages):
	if not stages:
		return []
	# Access is already checked: these are rows of the permitted Tasks.
	rows = frappe.get_all(
		"BD Follow-up",
		filters={"parenttype": "Task", "parent": ("in", [row.name for row in stages])},
		fields=["parent", "follow_up_date", "party", "department", "follow_up_type", "feedback", "added_by"],
		order_by="follow_up_date asc, creation asc",
	)
	users = names_of("User", "full_name", [row.added_by for row in rows])
	for row in rows:
		row.added_by_name = users.get(row.added_by) or row.added_by
	return rows


def names_of(doctype, title_field, names):
	names = list({name for name in names if name})
	if not names:
		return {}
	return dict(frappe.get_all(doctype, {"name": ("in", names)}, ["name", title_field], as_list=True))


def count_rows(child_doctype, parents, **filters):
	if not parents:
		return Counter()
	return Counter(
		frappe.get_all(child_doctype, {"parenttype": "Task", "parent": ("in", parents), **filters}, pluck="parent")
	)


def _count_sub_tasks(stages):
	if not stages:
		return Counter()
	filters = {"type": rules.BD_TASK_TYPE, "parent_task": ("in", stages)}
	return Counter(frappe.get_all("Task", filters, pluck="parent_task"))


def outcome(status):
	if status in rules.POSITIVE:
		return "done"
	return "unsuccessful" if status in rules.NEGATIVE else "open"


def is_overdue(row):
	return bool(row.bd_status in rules.OPEN and row.exp_end_date and getdate(row.exp_end_date) < getdate())


def check_not_changed(doc, modified):
	if get_datetime(modified) != get_datetime(doc.modified):
		frappe.throw(
			_("This record was changed by someone else. Refresh and try again."), frappe.TimestampMismatchError
		)
