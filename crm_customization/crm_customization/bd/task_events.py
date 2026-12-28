# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

"""Task hooks for BD work. Tasks of any other type are left alone."""

import frappe
from frappe import _
from frappe.desk.form import assign_to
from frappe.utils import getdate, nowdate

from crm_customization.crm_customization.bd import access
from crm_customization.crm_customization.bd import stage_rules as rules
from crm_customization.crm_customization.bd.stage_validator import StageValidator


def is_stage_task(doc) -> bool:
	return doc.get("type") == rules.BD_TASK_TYPE and not doc.get("parent_task")


def is_sub_task(doc) -> bool:
	return doc.get("type") == rules.BD_TASK_TYPE and bool(doc.get("parent_task"))


def before_insert(doc, method=None):
	if is_stage_task(doc):
		doc.bd_status = doc.bd_status or "Not Started"
		doc.exp_start_date = doc.exp_start_date or nowdate()
		_copy_checklist(doc)


def before_validate(doc, method=None):
	if doc.get("type") == rules.BD_TASK_TYPE and not hasattr(doc, "lead"):
		# productivity_next reads doc.lead when a Task completes, and fails on
		# a site where Task has no such field.
		doc.lead = None

	before = doc.get_doc_before_save()
	if is_stage_task(doc) or (before and is_stage_task(before)):
		_set_owner_user(doc)
		_copy_to_productivity(doc)
		access.check_new_task(doc)
		StageValidator(doc, before).run()
		_set_native_fields(doc)
	elif is_sub_task(doc):
		_link_sub_task(doc)
		_read_from_productivity(doc, before)
		_copy_to_productivity(doc)
		access.check_new_task(doc)


def before_save(doc, method=None):
	"""productivity_next turns an Overdue group Task back to Open on each save."""
	if not is_stage_task(doc) or doc.status != "Open" or not doc.exp_end_date:
		return
	if getdate(doc.exp_end_date) < getdate():
		doc.status = "Overdue"
		_refresh_color(doc)


def on_update(doc, method=None):
	if is_sub_task(doc):
		_sync_assignment(doc, doc.status in ("Completed", "Cancelled"))
	if not is_stage_task(doc):
		return
	_sync_assignment(doc, doc.bd_status in rules.CLOSED)
	_sync_sub_task_owner(doc)
	if doc.bd_stage == rules.REGISTRATION:
		frappe.db.set_value("BD Registration", doc.bd_registration, registration_mirror(doc))
	elif doc.bd_category:
		frappe.db.set_value("BD GBS", doc.bd_gbs, "category", doc.bd_category)


def on_trash(doc, method=None):
	if not is_stage_task(doc) or doc.bd_stage != rules.REGISTRATION:
		return
	if frappe.flags.deleting_bd_registration != doc.bd_registration:
		frappe.throw(_("Delete the BD Registration {0} instead of its Task.").format(doc.bd_registration))


def registration_mirror(task) -> dict:
	"""Values the Registration shows. The Task owns them."""
	return {
		"assigned_to": task.bd_owner,
		"date_received": task.exp_start_date,
		"expected_completion_date": task.exp_end_date,
		"reg_status": task.bd_status,
		"reg_expires_on": task.bd_expires_on,
	}


def _copy_checklist(doc):
	if doc.bd_stage not in rules.STAGES:
		return
	if not frappe.db.exists("BD Checklist", doc.bd_stage):
		frappe.throw(_("BD Checklist {0} is missing. Create it before adding this stage.").format(doc.bd_stage))

	checklist = frappe.get_doc("BD Checklist", doc.bd_stage)
	doc.bd_checklist = checklist.name
	doc.set("bd_steps", [])
	doc.set("bd_documents", [])
	for row in checklist.steps:
		doc.append(
			"bd_steps",
			{"process_step": row.process_step, "description": row.description, "document_url": row.document_url},
		)
	for row in checklist.documents:
		doc.append("bd_documents", {"required_check": row.required_check})


def _set_owner_user(doc):
	if not doc.bd_owner:
		return
	access.check_can_be_assigned(doc.bd_owner)
	doc.bd_assignee = doc.bd_owner


def _copy_to_productivity(doc):
	"""productivity_next has its own Assignee on Task. Not every site has that app."""
	if doc.meta.has_field("assignee"):
		doc.assignee = doc.bd_assignee


def _read_from_productivity(doc, before):
	"""A sub-task may be given to someone on the Task form, which shows Assignee there."""
	if not doc.meta.has_field("assignee"):
		return
	changed = before and before.assignee != doc.assignee and before.bd_assignee == doc.bd_assignee
	if changed or not doc.bd_assignee:
		doc.bd_assignee = doc.assignee


def _set_native_fields(doc):
	doc.is_group = 1
	doc.status = rules.native_status(doc.bd_status)
	doc.bd_is_achievement = int(rules.is_achievement(doc.bd_stage, doc.bd_status))
	doc.completed_on = doc.bd_completed_on
	if doc.status != "Completed":
		doc.completed_by = None
	elif not doc.completed_by and frappe.session.user != "Administrator":
		doc.completed_by = frappe.session.user
	_refresh_color(doc)

	# ERPNext refuses to complete a Task with open children for everyone, but
	# the BD Manager is exempt. The link itself stays on the child's parent_task.
	if doc.status == "Completed" and not rules.rules_enforced():
		doc.depends_on = [row for row in doc.depends_on if _is_closed(row.task)]


def _is_closed(task):
	return frappe.db.get_value("Task", task, "status") in ("Completed", "Cancelled")


def _refresh_color(doc):
	if hasattr(doc, "set_color"):
		doc.set_color()


def _link_sub_task(doc):
	parent = frappe.db.get_value(
		"Task",
		doc.parent_task,
		["type", "bd_stage", "bd_status", "bd_registration", "bd_gbs", "bd_owner"],
		as_dict=True,
	)
	if not parent or parent.type != rules.BD_TASK_TYPE or not parent.bd_stage:
		frappe.throw(_("The parent of a BD sub-task must be a BD stage Task."))
	if doc.is_new() and parent.bd_status in rules.CLOSED:
		frappe.throw(_("Reopen the stage before adding a sub-task."))

	doc.bd_registration = parent.bd_registration
	doc.bd_gbs = parent.bd_gbs
	doc.bd_owner = parent.bd_owner
	doc.bd_stage = None
	doc.bd_status = None
	doc.bd_is_achievement = 0


def _sync_sub_task_owner(doc):
	"""Sub-tasks carry the stage owner, so phase 2 access follows a handover."""
	before = doc.get_doc_before_save()
	if before and before.bd_owner != doc.bd_owner:
		frappe.db.set_value(
			"Task", {"parent_task": doc.name, "type": rules.BD_TASK_TYPE}, "bd_owner", doc.bd_owner
		)


def _sync_assignment(doc, is_closed):
	before = doc.get_doc_before_save()
	if before and before.bd_assignee and before.bd_assignee != doc.bd_assignee:
		assign_to.remove("Task", doc.name, before.bd_assignee, ignore_permissions=True)

	if is_closed or not doc.bd_assignee:
		return
	todo = {"reference_type": "Task", "reference_name": doc.name, "allocated_to": doc.bd_assignee, "status": "Open"}
	if not frappe.db.exists("ToDo", todo):
		assign_to.add(
			{"assign_to": [doc.bd_assignee], "doctype": "Task", "name": doc.name, "description": doc.subject},
			ignore_permissions=True,
		)
