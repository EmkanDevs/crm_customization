import frappe

from crm_customization.crm_customization.doctype.subsidairy_company.subsidairy_company import (
	TASK_DOCTYPE,
	clean_follow_ups,
)


def execute():
	"""Run the follow-ups clean-up (see SubsidairyCompany.clean_follow_ups) on
	rows saved before it existed. Only rows whose value changes are written, and
	modified dates are kept. A row with unreadable JSON is logged and left as is."""
	rows = frappe.get_all(
		TASK_DOCTYPE,
		filters=[["follow_ups", "is", "set"]],
		fields=["name", "follow_ups"],
		limit_page_length=0,
	)
	for r in rows:
		try:
			cleaned = clean_follow_ups(r.follow_ups, r.name)
		except frappe.ValidationError:
			frappe.log_error(f"Unreadable follow_ups on {r.name}", "clean_bd_task_follow_ups")
			continue
		if cleaned != r.follow_ups:
			frappe.db.set_value(TASK_DOCTYPE, r.name, "follow_ups", cleaned, update_modified=False)
