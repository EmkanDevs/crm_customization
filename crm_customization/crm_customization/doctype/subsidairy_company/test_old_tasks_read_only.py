# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

import frappe
import frappe.client
from frappe.tests.utils import FrappeTestCase

from crm_customization.crm_customization.page.bd_task_center.bd_task_center import get_bd_task, save_bd_task


class TestOldTasksReadOnly(FrappeTestCase):
	def setUp(self):
		frappe.db.savepoint("old_tasks")
		self.client = frappe.get_doc(doctype="Customer", customer_name="Old Task Client", customer_type="Company").insert()
		doc = frappe.get_doc(doctype="Subsidairy Company", subsidairy_company="Old Task Company")
		for status in ("In Process", "Completed"):
			doc.append(
				"task_registered",
				{
					"client": self.client.name,
					"status": status,
					"expires_on": "2027-01-31",
					"follow_ups": '[{"type_of_follow_up":"Phone","feedback":"Called","follow_up_date":"2026-12-01"}]',
				},
			)
		doc.flags.adding_business_request = True
		self.company = doc.insert()

	def tearDown(self):
		frappe.db.rollback(save_point="old_tasks")

	def as_browser_sends_it(self):
		return frappe.parse_json(frappe.as_json(frappe.get_doc("Subsidairy Company", self.company.name)))

	def assertReadOnly(self, action, *args):
		self.assertRaisesRegex(frappe.ValidationError, "read only", action, *args)

	def test_other_fields_can_still_be_saved(self):
		values = self.as_browser_sends_it()
		values["cr_no"] = "CR-77"
		saved = frappe.client.save(values)
		self.assertEqual(saved.cr_no, "CR-77")
		self.assertEqual(len(saved.task_registered), 2)

	def test_edit_add_and_delete_are_refused(self):
		edited, added, deleted = (self.as_browser_sends_it() for _ in range(3))
		edited["task_registered"][0]["status"] = "Completed"
		added["task_registered"].append({"client": self.client.name})
		deleted["task_registered"].pop()
		for values in (edited, added, deleted):
			self.assertReadOnly(frappe.client.save, values)

	def test_row_cannot_be_changed_on_its_own(self):
		row = self.company.task_registered[0]
		self.assertReadOnly(frappe.client.set_value, row.doctype, row.name, "status", "Completed")

	def test_new_company_cannot_bring_rows(self):
		values = {"doctype": "Subsidairy Company", "subsidairy_company": "Copied Company"}
		self.assertReadOnly(frappe.client.insert, {**values, "task_registered": [{"client": self.client.name}]})
		self.assertTrue(frappe.client.insert(values))

	def test_bd_task_center_only_shows_the_task(self):
		serial = self.company.task_registered[0].serial_number
		self.assertFalse(get_bd_task(serial)["can_write"])
		self.assertReadOnly(save_bd_task, serial, {"status": "Completed"})

	def test_submitted_business_request_still_adds_its_row(self):
		request = frappe.get_doc(
			doctype="Business Request",
			customer=self.client.name,
			subsidairy_company=self.company.name,
			request_category=frappe.get_all("BD Request Category", pluck="name", limit=1)[0],
			registration=1,
		)
		request.flags.ignore_mandatory = True
		request.insert()
		request.submit()
		self.company.reload()
		self.assertEqual([row.stage or "" for row in self.company.task_registered], ["", "", "Registration"])
