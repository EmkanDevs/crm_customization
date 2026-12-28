# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

import frappe
from frappe.permissions import add_permission
from frappe.utils import add_days, getdate, nowdate

from crm_customization.crm_customization.doctype.bd_registration import test_bd_registration as base
from crm_customization.crm_customization.page.alessa_management_bd.alessa_management_bd import get_dashboard_data
from crm_customization.crm_customization.report.registration_and_qualification.registration_and_qualification import (
	execute,
)


class TestRegistrationReport(base.FrappeTestCase):
	@classmethod
	def setUpClass(cls):
		super().setUpClass()
		frappe.db.set_single_value("BD Settings", {"enforce_rules": 1, "phase": "1"})
		cls.sara = base.make_user("sara")
		cls.omar = base.make_user("omar")
		cls.omar.add_roles("BD User")
		# The live site gives BD Users this permission in Role Permissions Manager.
		add_permission("Subsidairy Company", "BD User")
		cls.category = base.make("BD Request Category", bd_request_category="BD Test 9COM").name
		cls.subsidiary = base.make("Subsidairy Company", subsidairy_company="BD Test Gulf Works")
		cls.client = base.make_customer("BD Test Northstar")

	setUp = base.TestBDRegistration.setUp
	tearDown = base.TestBDRegistration.tearDown
	register = base.TestBDRegistration.register
	approved_package = base.TestBDRegistration.approved_package
	close = base.TestBDRegistration.close

	def stage(self, package):
		return base.TestBDRegistration.stage(self, package, bd_category=self.category)

	def add_old_rows(self, *rows):
		doc = frappe.get_doc("Subsidairy Company", self.subsidiary.name)
		for row in rows:
			doc.append("task_registered", {"client": self.client.name, **row})
		# The table is read only, so add the rows the way a Business Request does.
		doc.flags.adding_business_request = True
		doc.save()

	def report(self, period_type="Monthly", **filters):
		filters = {"period_type": period_type, "year": str(getdate().year), "subsidiary_company": self.subsidiary.name, **filters}
		_columns, rows, message, _chart, summary = execute(filters)
		self.message = message
		self.totals = {card["label"]: card["value"] for card in summary}
		return rows

	def test_old_and_new_are_shown_together(self):
		self.add_old_rows({"stage": "Prequalification", "status": "In Process", "p_q": "Yes", "gbs": "Roads"})
		self.stage(self.approved_package())
		rows = self.report()
		self.assertEqual([row["source"] for row in rows], ["New", "New", "Old"])
		self.assertEqual([row["bd_stage"] for row in rows], ["Registration", "Prequalification", "Prequalification"])
		self.assertEqual([row["stage"] for row in rows], ["Registered", "Not Started", "PQ"])
		self.assertEqual((self.totals["Total Registrations"], self.totals["Total PQ"]), (1, 2))

	def test_same_work_is_counted_once(self):
		self.add_old_rows(
			{"stage": "Registration", "status": "Completed", "reg": "Yes"},
			{"stage": "Prequalification", "status": "Completed", "p_q": "Yes", "gbs": " civil "},
			{"stage": "Prequalification", "status": "Completed", "p_q": "Yes", "gbs": "Roads"},
			{"stage": "Prequalification", "status": "Completed", "p_q": "Yes"},
		)
		self.assertEqual(len(self.report()), 4)
		self.stage(self.approved_package())
		self.assertEqual(sorted(row["source"] for row in self.report()), ["New", "New", "Old", "Old"])
		# A filter that hides the new row must not bring its old row back.
		self.assertEqual(len(self.report(stage="Prequalification", status="Completed")), 2)

	def test_new_work_counts_in_the_month_it_was_completed(self):
		package = self.approved_package()
		self.stage(package)
		today = getdate()
		done, still_open = self.report()
		self.assertEqual(done[today.strftime("%b").lower()], 1)
		self.assertEqual(getdate(done["completed_on"]), today)
		self.assertNotIn(today.strftime("%b").lower(), still_open)
		self.assertEqual(self.report("Quarterly")[0][f"q{(today.month + 2) // 3}"], 1)
		self.assertEqual(self.report("Yearly")[0][str(today.year)], 1)

	def test_failed_stage_is_not_in_any_month(self):
		registration = self.register()
		reason = frappe.get_all("Delay Reason", pluck="name", limit=1)[0]
		self.close(registration.get_registration_task(), "Rejected", bd_reason=reason, bd_completed_on=nowdate())
		row = self.report("Yearly")[0]
		self.assertNotIn(str(getdate().year), row)
		self.assertEqual(row["stage"], "Not Started")

	def test_filters(self):
		self.add_old_rows({"stage": "PQ Project", "status": "In Process", "pq_project": "Yes"})
		self.stage(self.approved_package())
		self.assertEqual(len(self.report(vendor=self.client.name)), 3)
		self.assertEqual(self.report(vendor=base.make_customer("BD Test Other").name), [])
		self.assertEqual([r["source"] for r in self.report(stage="PQ Project")], ["Old"])
		self.assertEqual([r["bd_stage"] for r in self.report(status="Qualified")], ["Registration"])
		self.assertEqual([r["source"] for r in self.report(opportunity_stage="PQ")], ["Old"])
		self.assertEqual([r["bd_stage"] for r in self.report(client_category=self.category)], ["Prequalification"])

	def test_sub_tasks_are_not_rows(self):
		task = self.register().get_registration_task()
		base.make("Task", subject="Bank letter", type="BD", parent_task=task.name, bd_assignee=self.omar.name)
		self.assertEqual(len(self.report()), 1)

	def test_user_without_task_access_still_sees_old_rows(self):
		self.add_old_rows({"stage": "Registration", "status": "In Process"})
		self.register(client=base.make_customer("BD Test Other").name)
		user = base.make_user("viewer")
		user.set("roles", [])
		user.add_roles("BD User", "Sales User")
		frappe.set_user(user.name)
		self.assertEqual([row["source"] for row in self.report()], ["Old"])
		self.assertIn("do not have access", self.message)

	def test_phase_2_shows_only_own_stages(self):
		self.register()
		self.register(client=base.make_customer("BD Test Other").name, assigned_to=self.omar.name)
		frappe.db.set_single_value("BD Settings", "phase", "2")
		frappe.set_user(self.omar.name)
		self.assertEqual([row["client"] for row in self.report()], ["BD Test Other"])

	def test_old_dashboard_does_not_change(self):
		self.add_old_rows({"stage": "Registration", "status": "In Process", "expires_on": add_days(nowdate(), 5)})
		before = get_dashboard_data({})
		self.stage(self.approved_package())
		self.assertEqual(get_dashboard_data({}), before)
