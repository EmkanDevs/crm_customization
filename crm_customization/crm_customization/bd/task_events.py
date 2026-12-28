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
		access.check_new_task(doc)
		StageValidator(doc, before).run()
		_set_native_fields(doc)
	elif is_sub_task(doc):
		_link_sub_task(doc)
		access.check_new_task(doc)


def before_save(doc, method=None):
	"""productivity_next turns an Overdue group Task back to Open on each save."""
	if not is_stage_task(doc) or doc.status != "Open" or not doc.exp_end_date:
		return
	if getdate(doc.exp_end_date) < getdate():
		doc.status = "Overdue"
		_refresh_color(doc)


def on_update(doc, method=None):
	if not is_stage_task(doc):
		return
	_sync_assignment(doc)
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
	template = rules.PROCESS_FLOWS.get(doc.bd_stage)
	if not template:
		return
	if not frappe.db.exists("Process Flow", template):
		frappe.throw(_("Process Flow {0} is missing. Create it before adding this stage.").format(template))

	flow = frappe.get_doc("Process Flow", template)
	doc.process_flow = flow.name
	doc.set("process_flow_steps", [])
	doc.set("process_flow_checks", [])
	for row in flow.process_flow_step:
		doc.append(
			"process_flow_steps",
			{
				"process_step": row.process_step,
				"description": row.description,
				"document_url": row.document_url,
			},
		)
	for row in flow.process_flow_check:
		doc.append("process_flow_checks", {"required_check": row.required_check})


def _set_owner_user(doc):
	if not doc.bd_owner:
		return
	access.check_can_be_assigned(doc.bd_owner)
	doc.assignee = doc.bd_owner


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


def _sync_assignment(doc):
	before = doc.get_doc_before_save()
	if before and before.assignee and before.assignee != doc.assignee:
		assign_to.remove("Task", doc.name, before.assignee, ignore_permissions=True)

	if doc.bd_status in rules.CLOSED:
		return
	todo = {"reference_type": "Task", "reference_name": doc.name, "allocated_to": doc.assignee, "status": "Open"}
	if not frappe.db.exists("ToDo", todo):
		assign_to.add(
			{"assign_to": [doc.assignee], "doctype": "Task", "name": doc.name, "description": doc.subject},
			ignore_permissions=True,
		)
