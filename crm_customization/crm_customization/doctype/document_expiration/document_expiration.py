# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import add_days, getdate, nowdate

# Changing any of these starts a new reminder cycle.
REMINDER_FIELDS = ("reminder_in_days", "department", "valid_from", "expire_on")


class DocumentExpiration(Document):
	def validate(self):
		if not self.is_new() and self._reminder_cycle_changed():
			self.last_reminder_sent = None

	def _reminder_cycle_changed(self):
		return any(self.has_value_changed(field) for field in REMINDER_FIELDS)


def check_document_expiration():
	"""Daily job: queue one reminder email for each document past its reminder date."""
	today = getdate(nowdate())

	docs = frappe.get_all(
		"Document Expiration",
		filters={"last_reminder_sent": ["is", "not set"]},
		fields=["name", "creation", "reminder_in_days", "department"],
	)

	for doc in docs:
		if not doc.reminder_in_days or not doc.department:
			continue

		reminder_date = add_days(getdate(doc.creation), int(doc.reminder_in_days))
		if today <= reminder_date:
			continue

		recipients = get_recipients(doc.department)
		if not recipients:
			continue

		send_expiry_email(doc.name, recipients, reminder_date)
		# Skip the modified timestamp so the reminder does not look like a user edit.
		frappe.db.set_value(
			"Document Expiration", doc.name, "last_reminder_sent", today, update_modified=False
		)


def send_expiry_email(docname, recipients, reminder_date):
	doc_url = frappe.utils.get_url_to_form("Document Expiration", docname)

	subject = _("Document Expired: {0}").format(docname)
	message = f"""
	<p>The document <b>{frappe.utils.escape_html(docname)}</b> has exceeded its reminder period.</p>
	<p><b>Reminder Date:</b> {reminder_date}</p>
	<p><a href="{doc_url}">View Document</a></p>
	<p>Please take necessary action.</p>
	"""
	# delayed=True only queues the mail. The scheduler commits after the job.
	frappe.sendmail(
		recipients=recipients,
		subject=subject,
		message=message,
		reference_doctype="Document Expiration",
		reference_name=docname,
		delayed=True,
	)


def get_recipients(department):
	officer = frappe.db.get_value(
		"Department Officer",
		{"department": department},
		["department_officer", "department_head"],
		as_dict=True,
	)
	if not officer:
		return []
	return [user for user in (officer.department_officer, officer.department_head) if user]
