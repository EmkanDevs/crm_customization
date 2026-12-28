# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

"""Server methods shared by the BD tabs: registrations, packages and stages.

Every save goes through the documents, so the normal permissions and the BD
rules apply here exactly as they do on the Task form.
"""

from collections import Counter

import frappe
from frappe import _
from frappe.utils import strip_html

from crm_customization.crm_customization.bd import stage_rules as rules
from crm_customization.crm_customization.bd.gbs_projects import get_linked_projects
from crm_customization.crm_customization.bd.stage_queries import (
	EDITABLE_FIELDS,
	STAGE_FIELDS,
	check_not_changed,
	get_follow_ups,
	get_stage_task,
	get_stages,
	is_overdue,
	names_of,
	outcome,
)


@frappe.whitelist(methods=["GET", "POST"])
def get_registration_page(name: str) -> dict:
	"""Everything the client page shows: registration, packages and follow-ups."""
	registration = frappe.get_doc("BD Registration", name)
	registration.check_permission("read")

	stages = get_stages({"bd_registration": name})
	registration_task = next((row for row in stages if row.bd_stage == rules.REGISTRATION), None)
	# In phase 2 the Task may be hidden from this user, so read the copied status.
	approved = registration.reg_status in rules.POSITIVE

	return {
		"registration": registration.as_dict(),
		"owner_name": frappe.db.get_value("User", registration.assigned_to, "full_name"),
		"registration_task": registration_task,
		"packages": _get_packages(name, stages),
		"follow_ups": get_follow_ups(stages),
		"package_block_reason": ""
		if approved
		else _("A GBS can be added only after the registration is Completed or Qualified."),
	}


@frappe.whitelist(methods=["GET", "POST"])
def get_stage(name: str) -> dict:
	"""One stage Task with its checklist, for the quick window."""
	task = get_stage_task(name, "read")
	stage = {fieldname: task.get(fieldname) for fieldname in STAGE_FIELDS}
	stage["owner_name"] = frappe.db.get_value("User", task.bd_owner, "full_name")
	stage["steps"] = [
		{"name": row.name, "label": row.process_step, "completed": row.completed}
		for row in task.process_flow_steps
	]
	stage["checks"] = [
		{"name": row.name, "label": row.required_check, "completed": row.completed, "file_url": row.bd_file}
		for row in task.process_flow_checks
	]
	stage["can_write"] = task.has_permission("write")
	return stage


@frappe.whitelist(methods=["GET", "POST"])
def get_owners() -> list[dict]:
	"""Users who can own a stage.

	A plain list, because BD people may not read the User doctype, so a Link
	field would show them nobody.
	"""
	frappe.has_permission("BD Registration", "read", throw=True)
	users = frappe.get_all(
		"User",
		filters={"enabled": 1, "user_type": "System User", "name": ("not in", frappe.STANDARD_USERS)},
		fields=["name", "full_name"],
		order_by="full_name asc",
	)
	return [{"value": user.name, "label": f"{user.full_name} ({user.name})"} for user in users]


@frappe.whitelist(methods=["GET", "POST"])
def get_stage_counts(subsidiary: str | None = None, client: str | None = None) -> dict:
	"""Total, done, open, overdue and unsuccessful stage Tasks per stage."""
	filters = {"type": rules.BD_TASK_TYPE, "parent_task": ("is", "not set"), "bd_stage": ("in", rules.STAGES)}
	scope = {"subsidiary_company": subsidiary, "client": client}
	scope = {key: value for key, value in scope.items() if value}
	if scope:
		names = frappe.get_list("BD Registration", scope, pluck="name", limit_page_length=0)
		filters["bd_registration"] = ("in", names or [""])

	counts = {stage: Counter(total=0, done=0, open=0, overdue=0, unsuccessful=0) for stage in rules.STAGES}
	fields = ["bd_stage", "bd_status", "exp_end_date"]
	for row in frappe.get_list("Task", filters, fields, limit_page_length=0):
		count = counts[row.bd_stage]
		count["total"] += 1
		count[outcome(row.bd_status)] += 1
		count["overdue"] += is_overdue(row)
	return {stage: dict(count) for stage, count in counts.items()}


@frappe.whitelist(methods=["POST"])
def create_registration(
	subsidiary_company: str,
	client: str,
	assigned_to: str,
	expected_completion_date: str | None = None,
	date_received: str | None = None,
	bd_task_reference: str | None = None,
	vendor_no: str | None = None,
) -> str:
	registration = frappe.new_doc("BD Registration")
	registration.update(
		{
			"subsidiary_company": subsidiary_company,
			"client": client,
			"assigned_to": assigned_to,
			"expected_completion_date": expected_completion_date or None,
			"date_received": date_received or None,
			"bd_task_reference": bd_task_reference or None,
			"vendor_no": vendor_no,
		}
	)
	return registration.insert().name


@frappe.whitelist(methods=["POST"])
def save_registration(name: str, modified: str, values: dict | str, vendor_no: str | None = None) -> None:
	"""Save the registration panel: Vendor No here, everything else on the Task."""
	task = frappe.get_doc("BD Registration", name).get_registration_task()
	save_stage(task.name, modified, values)

	# Saving the Task updates the Registration, so load it only now.
	registration = frappe.get_doc("BD Registration", name)
	if (registration.vendor_no or "") != (vendor_no or ""):
		registration.vendor_no = vendor_no
		registration.save()


@frappe.whitelist(methods=["POST"])
def create_package(registration: str, gbs: str, assigned_to: str | None = None) -> str:
	package = {"registration": registration, "gbs": gbs, "assigned_to": assigned_to or None}
	return frappe.get_doc({"doctype": "BD GBS", **package}).insert().name


@frappe.whitelist(methods=["POST"])
def create_stage(
	gbs: str,
	stage: str,
	owner: str,
	expected_completion_date: str | None = None,
	category: str | None = None,
	project: str | None = None,
	rfq_no: str | None = None,
	rfq_received_on: str | None = None,
) -> str:
	package = frappe.get_doc("BD GBS", gbs)
	package.check_permission("read")
	task = frappe.new_doc("Task")
	task.update(
		{
			"type": rules.BD_TASK_TYPE,
			"subject": f"{stage} · {package.gbs}"[:140],
			"bd_stage": stage,
			"bd_gbs": gbs,
			"bd_owner": owner,
			"exp_end_date": expected_completion_date or None,
			"bd_category": category or None,
		}
	)
	if stage == rules.PQ_PROJECT:
		task.bd_project = project or None
	if stage == rules.RFQ_INVITATION:
		task.update({"bd_rfq_no": rfq_no, "bd_rfq_received_on": rfq_received_on or None})
	return task.insert().name


@frappe.whitelist(methods=["POST"])
def save_stage(
	name: str,
	modified: str,
	values: dict | str,
	checks: list | str | None = None,
	steps: list | str | None = None,
	files: dict | str | None = None,
) -> None:
	"""Save a stage. `checks` and `steps` are the ticked row names, or None to leave them.

	`files` holds the file URL of each required document, by row name.
	"""
	task = get_stage_task(name, "write")
	check_not_changed(task, modified)

	for fieldname, value in frappe.parse_json(values).items():
		if fieldname in EDITABLE_FIELDS:
			task.set(fieldname, value or None)
	_tick(task.process_flow_checks, checks)
	_tick(task.process_flow_steps, steps)
	_link_files(task, files)
	task.save()


@frappe.whitelist(methods=["POST"])
def add_follow_up(
	task: str,
	party: str,
	feedback: str,
	follow_up_date: str | None = None,
	department: str | None = None,
	follow_up_type: str | None = None,
) -> None:
	stage = get_stage_task(task, "write")
	stage.append(
		"bd_follow_ups",
		{
			"follow_up_date": follow_up_date or None,
			"party": party,
			"department": department or None,
			"follow_up_type": follow_up_type,
			"feedback": strip_html(feedback),
		},
	)
	stage.save()


def _get_packages(registration, stages):
	packages = frappe.get_list(
		"BD GBS",
		filters={"registration": registration},
		fields=["name", "gbs", "category", "assigned_to"],
		order_by="creation asc",
		limit_page_length=0,
	)
	names = names_of("User", "full_name", [package.assigned_to for package in packages])
	projects = get_linked_projects([package.name for package in packages])
	for package in packages:
		package.projects = projects[package.name]
		package.assigned_to_name = names.get(package.assigned_to)
		package.stages = [row for row in stages if row.bd_gbs == package.name]
	return packages


def _tick(rows, completed):
	if completed is None:
		return
	completed = set(frappe.parse_json(completed))
	for row in rows:
		row.completed = int(row.name in completed)


def _link_files(task, files):
	"""Only a file of this Task may be linked, so the Task's permissions protect it."""
	files = frappe.parse_json(files) or {}
	for row in task.process_flow_checks:
		url = files.get(row.name, row.bd_file) or None
		if url and url != row.bd_file:
			own_file = {"file_url": url, "attached_to_doctype": "Task", "attached_to_name": task.name}
			if not frappe.db.exists("File", own_file):
				frappe.throw(_("Attach the file for {0} again.").format(row.required_check))
		row.bd_file = url
