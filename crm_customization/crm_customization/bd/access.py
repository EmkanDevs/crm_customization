# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

"""Who may see and edit BD Tasks (FDD 5.5), switched by BD Settings > Phase.

Phase 1: the whole BD team works on every Task, so nothing is restricted here.
Phase 2: a person gets the stages they own, the sub-tasks of those stages and
the sub-tasks given to them. The BD Manager still gets everything.
"""

import frappe
from frappe import _

from crm_customization.crm_customization.bd import stage_rules as rules


def own_tasks_only(user: str | None = None) -> bool:
	user = user or frappe.session.user
	if user == "Administrator" or frappe.db.get_single_value("BD Settings", "phase") != "2":
		return False
	return "BD Manager" not in frappe.get_roles(user)


def task_query_conditions(user: str | None = None) -> str:
	"""Hook: limits every Task list, count and report. Other Tasks are left alone."""
	user = user or frappe.session.user
	if not own_tasks_only(user):
		return ""
	user = frappe.db.escape(user)
	return (
		f"(ifnull(`tabTask`.type, '') != '{rules.BD_TASK_TYPE}'"
		f" or `tabTask`.bd_assignee = {user} or `tabTask`.bd_owner = {user})"
	)


def task_child_query_conditions(user: str | None = None, doctype: str | None = None) -> str:
	"""Hook: the rows of a Task follow the Task. Rows of a BD Checklist are left alone."""
	condition = task_query_conditions(user)
	if not condition:
		return ""
	return (
		f"(`tab{doctype}`.parenttype != 'Task'"
		f" or `tab{doctype}`.parent in (select `tabTask`.name from `tabTask` where {condition}))"
	)


def has_task_permission(doc, user: str | None = None) -> bool:
	"""Hook: opening or saving one Task. A new Task is checked by `check_new_task`."""
	user = user or frappe.session.user
	if doc.is_new() or not own_tasks_only(user):
		return True
	# Read the saved values: `doc` may already carry the values someone wants to save.
	saved = frappe.db.get_value("Task", doc.name, ["type", "bd_assignee", "bd_owner"], as_dict=True)
	if not saved or saved.type != rules.BD_TASK_TYPE:
		return True
	return user in (saved.bd_assignee, saved.bd_owner)


def check_new_task(doc) -> None:
	"""In phase 2 a person starts stages only for themselves, and sub-tasks only in their own stages."""
	if not doc.is_new() or not own_tasks_only():
		return
	if doc.bd_owner != frappe.session.user:
		frappe.throw(
			_("You can only create BD Tasks for yourself, or sub-tasks in your own stages."),
			frappe.PermissionError,
		)


def check_can_delete_stage() -> None:
	"""BD people get delete on Task from Projects User, but a stage holds the history of the work."""
	if not {"BD Manager", "System Manager"} & set(frappe.get_roles()):
		frappe.throw(
			_("Only a BD Manager can delete a BD stage. Set its status to Cancelled instead."),
			frappe.PermissionError,
		)


def check_can_be_assigned(user: str) -> None:
	if not frappe.db.exists("User", {"name": user, "enabled": 1, "user_type": "System User"}):
		frappe.throw(_("{0} is not an active user. Assign another person.").format(user))
