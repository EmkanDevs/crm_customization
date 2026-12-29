# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import getdate

from crm_customization.crm_customization.bd import stage_rules as rules
from crm_customization.crm_customization.bd.stage_queries import get_registration_task
from crm_customization.crm_customization.bd.task_events import registration_mirror


class BDRegistration(Document):
	def validate(self):
		if self.is_new():
			self._check_duplicate()
		else:
			self.update(registration_mirror(self.get_registration_task()))
		self._check_reference()

	def after_insert(self):
		self._create_registration_task()

	def on_trash(self):
		if frappe.db.exists("BD GBS", {"registration": self.name}):
			frappe.throw(_("Delete the GBS packages of {0} first.").format(self.name))
		frappe.flags.deleting_bd_registration = self.name
		try:
			frappe.delete_doc("Task", self.get_registration_task().name)
		finally:
			frappe.flags.deleting_bd_registration = None

	def get_registration_task(self):
		name = get_registration_task(self.name)
		if not name:
			frappe.throw(_("{0} has no Registration Task.").format(self.name))
		return frappe.get_doc("Task", name)

	def _check_duplicate(self):
		pair = {"subsidiary_company": self.subsidiary_company, "client": self.client}
		existing = frappe.db.get_value("BD Registration", pair)
		if existing:
			frappe.throw(
				_("{0} is already registered with {1}: {2}").format(
					self.subsidiary_company, self.client, existing
				),
				frappe.DuplicateEntryError,
			)

	def _check_reference(self):
		if not self.bd_task_reference:
			return
		request = frappe.db.get_value(
			"Business Request", self.bd_task_reference, ["subsidairy_company", "customer"], as_dict=True
		)
		if (request.subsidairy_company, request.customer) != (self.subsidiary_company, self.client):
			frappe.throw(
				_("Business Request {0} is for a different Subsidiary Company or Client.").format(
					self.bd_task_reference
				)
			)

	def _create_registration_task(self):
		task = frappe.get_doc(
			{
				"doctype": "Task",
				"type": rules.BD_TASK_TYPE,
				"subject": f"Registration · {self.client}"[:140],
				"bd_stage": rules.REGISTRATION,
				"bd_registration": self.name,
				"bd_owner": self.assigned_to,
				"bd_request_raised_date": self._request_raised_date(),
				"exp_start_date": self.date_received,
				"exp_end_date": self.expected_completion_date,
			}
		).insert()
		self.update(registration_mirror(task))

	def _request_raised_date(self):
		if not self.bd_task_reference:
			return None
		request = frappe.db.get_value(
			"Business Request", self.bd_task_reference, ["request_date", "creation"], as_dict=True
		)
		return request.request_date or getdate(request.creation)


def on_doctype_update():
	frappe.db.add_unique("BD Registration", ["subsidiary_company", "client"], "unique_subsidiary_client")
