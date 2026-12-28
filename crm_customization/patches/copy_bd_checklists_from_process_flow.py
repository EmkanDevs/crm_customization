import frappe

from crm_customization.setup.bd_masters import setup_bd_process

COPIES = (
	("Task Process Flow Check", "BD Checklist Document", "bd_documents", ("required_check", "completed", "bd_file")),
	("Task Process Flow Step", "BD Checklist Step", "bd_steps", ("process_step", "description", "document_url", "completed")),
)


def execute():
	"""BD stages kept their checklist and assignee in fields of productivity_next.

	They now have their own fields, because a site may not have that app. The old
	rows are left in place. Without that app there is nothing to copy.
	"""
	# The new Task fields are normally made after all patches.
	setup_bd_process()
	if not frappe.db.has_column("Task", "assignee"):
		return

	task = frappe.qb.DocType("Task")
	frappe.qb.update(task).set(task.bd_assignee, task.assignee).where(
		(task.type == "BD") & (task.bd_assignee.isnull() | (task.bd_assignee == ""))
	).run()
	frappe.qb.update(task).set(task.bd_checklist, task.bd_stage).where(
		(task.type == "BD") & task.process_flow.isnotnull() & task.bd_checklist.isnull()
	).run()

	stages = frappe.get_all("Task", {"type": "BD", "bd_stage": ("is", "set")}, pluck="name")
	for source, target, parentfield, fields in COPIES:
		_copy_rows(stages, source, target, parentfield, fields)


def _copy_rows(stages, source, target, parentfield, fields):
	done = set(frappe.get_all(target, {"parenttype": "Task", "parent": ("in", stages or [""])}, pluck="parent"))
	fields = [field for field in fields if frappe.db.has_column(source, field)]
	todo = [name for name in stages if name not in done]
	for row in frappe.get_all(source, {"parenttype": "Task", "parent": ("in", todo or [""])}, ["parent", "idx", *fields]):
		frappe.get_doc({"doctype": target, "parenttype": "Task", "parentfield": parentfield, **row}).db_insert()
