# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

import json

import frappe
from frappe import _
from frappe.utils import getdate
from frappe.model.document import Document
from frappe.utils.html_utils import sanitize_html

from crm_customization.crm_customization.doctype.subsidairy_company_task_register.subsidairy_company_task_register import (
	set_serial_numbers,
)

TASK_DOCTYPE = "Subsidairy Company Task Register"


def clean_follow_ups(value, row_label=None):
	"""Return a safe JSON string for a task's follow_ups, or None if empty.

	follow_ups is a JSON field, and Frappe's HTML sanitizer skips any value that
	parses as JSON. So feedback text was stored as typed and later shown as HTML.
	Here each row keeps only the three known keys, feedback gets the same
	sanitizer Frappe applies to Data fields, the type must be one of the
	type_of_follow_up options, and the date must be a real date.
	"""
	if not value:
		return None
	if isinstance(value, str):
		try:
			value = json.loads(value)
		except ValueError:
			frappe.throw(_("Follow-ups for {0} are not valid.").format(row_label or _("this task")))
	if not isinstance(value, list):
		frappe.throw(_("Follow-ups for {0} are not valid.").format(row_label or _("this task")))

	allowed_types = set((frappe.get_meta(TASK_DOCTYPE).get_options("type_of_follow_up") or "").split("\n"))

	rows = []
	for item in value:
		if not isinstance(item, dict):
			continue
		type_ = item.get("type_of_follow_up") or ""
		if not isinstance(type_, str) or type_ not in allowed_types:
			type_ = ""
		feedback = item.get("feedback") or ""
		feedback = str(feedback) if not isinstance(feedback, str) else feedback
		if "<" in feedback or ">" in feedback:
			feedback = sanitize_html(feedback, always_sanitize=True)
		date = item.get("follow_up_date") or ""
		if date:
			try:
				date = getdate(date).isoformat()
			except Exception:
				date = ""
		if type_ or feedback or date:
			rows.append({"type_of_follow_up": type_, "feedback": feedback, "follow_up_date": date})
	# Same text JSON.stringify gives in the browser, so the page's change check
	# does not see a cleaned value as an edit.
	return json.dumps(rows, separators=(",", ":"), ensure_ascii=False) if rows else None


class SubsidairyCompany(Document):
	def validate(self):
		self.check_tasks_not_changed()
		set_serial_numbers(self)
		self.set_request_raised_date()
		self.clean_follow_ups()

	def check_tasks_not_changed(self):
		"""Task Registered holds the old BD tasks and is read only.

		New work goes to BD Registration, BD GBS and BD Tasks. Only a submitted
		Business Request still adds its row here.
		"""
		if self.flags.adding_business_request:
			return
		if self.is_new():
			changed = bool(self.get("task_registered"))
		else:
			changed = not self.is_child_table_same("task_registered")
		if changed:
			frappe.throw(
				_("Task Registered is read only. Use the BD Registration, BD GBS and BD Tasks tabs for BD work."),
				title=_("Old BD Tasks Cannot Be Changed"),
			)

	def clean_follow_ups(self):
		for row in self.get("task_registered") or []:
			if row.get("follow_ups"):
				row.follow_ups = clean_follow_ups(row.follow_ups, row.serial_number or row.idx)

	def set_request_raised_date(self):
		# Fill Request Raised Date from the linked Business Request when it is left empty.
		# A manually entered date is kept as is.
		for row in self.get("task_registered") or []:
			if row.bd_task_reference and not row.request_raised_date:
				request_date, creation = frappe.db.get_value(
					"Business Request", row.bd_task_reference, ["request_date", "creation"]
				) or (None, None)
				date = request_date or creation
				if date:
					row.request_raised_date = getdate(date)
