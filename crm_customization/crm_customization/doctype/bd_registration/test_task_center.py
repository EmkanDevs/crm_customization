# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

import frappe
from frappe.permissions import add_permission
from frappe.utils import add_days, getdate, nowdate

from crm_customization.crm_customization.bd.task_api import get_task_page
from crm_customization.crm_customization.doctype.bd_registration import test_bd_registration as base
from crm_customization.crm_customization.page.bd_task_center.bd_task_center import get_bd_task, get_bd_tasks
from crm_customization.crm_customization.report.registration_and_qualification.registration_and_qualification import (
	execute,
)


class TestTaskCenter(base.FrappeTestCase):
	@classmethod
	def setUpClass(cls):
		super().setUpClass()
		frappe.db.set_single_value("BD Settings", {"enforce_rules": 0, "phase": "1"})
		cls.sara = base.make_user("sara")
		cls.omar = base.make_user("omar")
		cls.category = base.make("BD Request Category", bd_request_category="BD Test 9COM").name
		cls.subsidiary = base.make("Subsidairy Company", subsidairy_company="BD Test Gulf Works")
		cls.client = base.make_customer("BD Test Northstar")

	setUp = base.TestBDRegistration.setUp
	tearDown = base.TestBDRegistration.tearDown
	register = base.TestBDRegistration.register
	approved_package = base.TestBDRegistration.approved_package
	stage = base.TestBDRegistration.stage
	close = base.TestBDRegistration.close

	def add_old_rows(self, *rows):
		doc = frappe.get_doc("Subsidairy Company", self.subsidiary.name)
		for row in rows:
			doc.append("task_registered", {"client": self.client.name, **row})
		doc.flags.adding_business_request = True
		doc.save()
		return [row.serial_number for row in doc.task_registered]

	def sub_task(self, parent):
		return base.make("Task", subject="Bank letter", type="BD", parent_task=parent.name, bd_assignee=self.omar.name)

	def tasks(self, kind=None):
		rows = [row for row in get_bd_tasks()["tasks"] if row["subsidiary"] == self.subsidiary.name]
		return [row for row in rows if not kind or row["kind"] == kind]

	def test_new_and_old_tasks_are_listed(self):
		old = self.add_old_rows({"stage": "PQ Project", "status": "In Process", "gbs": "Roads", "assigned_to": self.omar.name})
		task = self.stage(self.approved_package(), bd_category=self.category)
		rows = {row["id"]: row for row in self.tasks()}
		self.assertEqual({row["kind"] for row in rows.values()}, {"New", "Old"})
		self.assertEqual(len(rows), 3)
		new = rows[task.name]
		self.assertEqual(
			(new["owner"], new["gbs"], new["stage"], new["status"], new["outcome"], new["client_name"]),
			(self.sara.name, "Civil", "Prequalification", "Not Started", "open", "BD Test Northstar"),
		)
		self.assertEqual((rows[old[0]]["owner_name"], rows[old[0]]["gbs"]), ("BD Test omar", "Roads"))

	def test_same_tasks_as_the_report(self):
		self.add_old_rows(
			{"stage": "Prequalification", "status": "Completed", "gbs": "Civil"},
			{"stage": "Prequalification", "status": "Completed", "gbs": "Roads"},
			{"status": "Not Started"},
		)
		self.stage(self.approved_package(), bd_category=self.category)
		filters = {"period_type": "Yearly", "year": getdate().year, "all_years": 1, "subsidiary_company": self.subsidiary.name}
		self.assertCountEqual([row["id"] for row in self.tasks()], [row["task_id"] for row in execute(filters)[1]])

	def test_any_stage_can_come_first_and_repeat(self):
		package = self.approved_package()
		self.stage(package, "RFQ Invitation")
		for _ in range(2):
			self.stage(package, "PQ Project")
		rows = [row for row in self.tasks() if row["stage"] != "Registration"]
		self.assertCountEqual(
			[(row["stage"], row["number"]) for row in rows], [("RFQ Invitation", 1), ("PQ Project", 1), ("PQ Project", 2)]
		)
		# Nothing is successful only because of its stage.
		self.assertEqual({row["outcome"] for row in rows}, {"open"})

	def test_outcome_and_overdue(self):
		package = self.approved_package()
		task = self.stage(package, bd_category=self.category)
		task.db_set("exp_end_date", add_days(nowdate(), -1))
		self.add_old_rows(
			{"stage": "PQ Project", "status": "Rejected", "expected_completion_date": add_days(nowdate(), -1)},
			{"stage": "PQ Project", "expected_completion_date": add_days(nowdate(), -1)},
		)
		found = sorted((row["kind"], row["outcome"], row["overdue"]) for row in self.tasks())
		self.assertEqual(
			found, [("New", "open", True), ("New", "won", False), ("Old", "lost", False), ("Old", "open", True)]
		)

	def test_sub_task_is_separate_and_under_its_stage(self):
		task = self.stage(self.approved_package(), bd_category=self.category)
		sub_task = self.sub_task(task)
		self.assertEqual(len(self.tasks("New")), 2)
		(row,) = self.tasks("Sub")
		self.assertEqual((row["id"], row["parent"], row["owner"]), (sub_task.name, task.name, self.omar.name))
		sub_task.db_set("status", "Completed")
		self.assertEqual(self.tasks("Sub")[0]["outcome"], "closed")

	def test_helper_sees_only_the_sub_task_in_phase_2(self):
		task = self.stage(self.approved_package(), bd_category=self.category)
		sub_task = self.sub_task(task)
		self.omar.add_roles("BD User")
		add_permission("Subsidairy Company", "BD User")
		frappe.db.set_single_value("BD Settings", "phase", "2")
		frappe.set_user(self.omar.name)
		self.assertEqual([(row["id"], row["parent"]) for row in self.tasks()], [(sub_task.name, "")])
		self.assertEqual(get_task_page(sub_task.name)["task"]["parent_task"], task.name)

	def test_old_task_details(self):
		serial = self.add_old_rows(
			{
				"stage": "PQ Project", "status": "In Process", "assigned_to": self.omar.name,
				"follow_ups": '[{"type_of_follow_up":"Phone","feedback":"Called","follow_up_date":"2026-12-01"}]',
			}
		)[0]
		task = get_bd_task(serial)
		self.assertEqual((task["owner_name"], task["client_name"], task["can_write"]), ("BD Test omar", "BD Test Northstar", False))
		self.assertEqual(task["follow_ups"][0]["feedback"], "Called")
		self.assertRaisesRegex(frappe.ValidationError, "not found", get_bd_task, "BD-Task-99999999")

	def test_user_without_task_access_sees_old_tasks_and_a_message(self):
		add_permission("Subsidairy Company", "BD User")
		self.add_old_rows({"stage": "PQ Project", "status": "In Process"})
		self.register()
		user = base.make_user("viewer")
		user.set("roles", [])
		user.add_roles("BD User", "Sales User")
		frappe.set_user(user.name)
		self.assertEqual([row["kind"] for row in self.tasks()], ["Old"])
		self.assertIn("do not have access", get_bd_tasks()["message"])
