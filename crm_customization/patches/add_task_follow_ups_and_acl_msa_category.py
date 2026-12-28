import json

import frappe


def execute():
	"""Move the old single follow-up (type + feedback) into the Follow-ups
	table, and add the ACL - MSA category."""
	if not frappe.db.exists("BD Request Category", "ACL - MSA"):
		frappe.get_doc({"doctype": "BD Request Category", "bd_request_category": "ACL - MSA"}).insert(
			ignore_permissions=True
		)

	rows = frappe.get_all(
		"Subsidairy Company Task Register",
		filters=[["follow_ups", "is", "not set"]],
		or_filters=[["type_of_follow_up", "is", "set"], ["feedback", "is", "set"]],
		fields=["name", "type_of_follow_up", "feedback"],
		limit_page_length=0,
	)
	for r in rows:
		data = [{
			"type_of_follow_up": r.type_of_follow_up or "",
			"feedback": r.feedback or "",
			"follow_up_date": "",
		}]
		frappe.db.set_value(
			"Subsidairy Company Task Register", r.name, "follow_ups", json.dumps(data),
			update_modified=False,
		)
