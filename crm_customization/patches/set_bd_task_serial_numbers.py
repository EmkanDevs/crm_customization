import frappe

from crm_customization.crm_customization.doctype.subsidairy_company_task_register.subsidairy_company_task_register import (
	next_serial_number,
)


def execute():
	"""Backfill Serial Number (BD-Task-00001...) on existing task rows, oldest first."""
	rows = frappe.get_all(
		"Subsidairy Company Task Register",
		filters={"parenttype": "Subsidairy Company", "serial_number": ("is", "not set")},
		fields=["name"],
		order_by="creation asc, parent asc, idx asc",
	)
	for row in rows:
		frappe.db.set_value(
			"Subsidairy Company Task Register",
			row.name,
			"serial_number",
			next_serial_number(),
			update_modified=False,
		)
