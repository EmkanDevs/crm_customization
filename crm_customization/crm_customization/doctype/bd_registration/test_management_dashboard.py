# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

import json

import frappe
from frappe.permissions import add_permission
from frappe.utils import add_days, getdate, nowdate

from crm_customization.crm_customization.doctype.bd_registration import test_bd_registration as base
from crm_customization.crm_customization.page.alessa_management_bd.alessa_management_bd import (
	get_dashboard_data,
	get_filter_options,
)
from crm_customization.crm_customization.report.business_request_insights import business_request_insights
from crm_customization.crm_customization.report.registration_and_qualification.registration_and_qualification import (
	execute,
)

OLD_PQ = {"stage": "Prequalification", "p_q": "Yes"}


class TestManagementDashboard(base.FrappeTestCase):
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

	def close(self, task, status="Qualified", **values):
		if task.bd_stage == "RFQ Invitation":
			values = {"bd_expires_on": None, **values}
		return base.TestBDRegistration.close(self, task, status, **values)

	def add_old_rows(self, *rows):
		doc = frappe.get_doc("Subsidairy Company", self.subsidiary.name)
		for row in rows:
			doc.append("task_registered", {"client": self.client.name, **row})
		doc.flags.adding_business_request = True
		doc.save()

	def request(self, **values):
		doc = frappe.get_doc(
			{
				"doctype": "Business Request", "name": f"BD-TEST-{frappe.generate_hash(length=6)}",
				"customer": self.client.name, "subsidairy_company": self.subsidiary.name,
				"request_date": nowdate(), **values,
			}
		)
		doc.db_insert()
		return doc.name

	def data(self, **filters):
		return get_dashboard_data({"subsidiary_company": self.subsidiary.name, **filters})

	def pipeline(self, **filters):
		pipeline = self.data(**filters)["pipeline"]
		return {stage: count for stage, count in zip(pipeline["categories"], pipeline["values"], strict=True) if count}

	def test_results_come_from_the_actual_stage(self):
		package = self.approved_package()
		self.close(self.stage(package, bd_category=self.category))
		self.close(self.stage(package, "RFQ Invitation"))
		self.stage(package, "RFQ Invitation")
		data = self.data()
		# The successful RFQ is not a PQ result, and it is not active any more.
		self.assertEqual([data[key] for key in ("reg_completed", "pq_completed", "rfq_active")], [1, 1, 1])
		month = {key: data["monthly_progress"][key][-1] for key in ("reg_approved", "pq_approved", "rfq_received")}
		self.assertEqual(month, {"reg_approved": 1, "pq_approved": 1, "rfq_received": 2})

	def test_one_record_across_packages(self):
		package = self.approved_package()
		electrical = base.make("BD GBS", registration=package.registration, gbs="Electrical")
		self.close(self.stage(package, bd_category=self.category))
		self.stage(electrical, bd_category=self.category)
		data = self.data()
		self.assertEqual((data["clients_records"], data["stage_rows"]), (1, 3))
		self.assertEqual(self.pipeline(), {"Qualified": 1})

	def test_business_request_is_counted_once(self):
		request = self.request()
		registration = self.register(bd_task_reference=request)
		self.assertEqual(registration.bd_task_reference, request)
		self.add_old_rows(
			{**OLD_PQ, "gbs": "Roads", "bd_task_reference": request},
			{**OLD_PQ, "gbs": "Bridges", "bd_task_reference": request},
			{**OLD_PQ, "gbs": "Ports", "bd_task_reference": self.request()},
		)
		self.assertEqual((self.data()["clients_records"], self.data()["stage_rows"]), (2, 4))

	def test_priority_comes_from_the_business_request(self):
		if not frappe.get_meta("Business Request").has_field("custom__priority"):
			self.skipTest("Priority is a field of the site")
		self.register(bd_task_reference=self.request(custom__priority="High"))
		data = self.data()
		self.assertEqual(data["high_priority"], 1)
		self.assertEqual(self.data(priority="High")["stage_rows"], 1)
		self.assertEqual([row["priority"] for row in data["priority_actions"]], ["High"])

	def test_old_registration_is_counted_once_and_gives_way_to_the_new_one(self):
		old = {**OLD_PQ, "status": "Not Started", "registration_status": "Registered"}
		self.add_old_rows({**old, "gbs": "Roads"}, {**old, "gbs": "Bridges"})
		self.assertEqual((self.data()["reg_completed"], self.data()["reg_pending"]), (1, 0))
		registration = self.register()
		self.assertEqual(self.data()["reg_completed"], 0)
		self.close(registration.get_registration_task())
		self.assertEqual(self.data()["reg_completed"], 1)

	def test_old_registration_row_is_not_a_pq_result(self):
		self.add_old_rows({"stage": "Registration", "status": "Completed", "reg": "Yes"})
		data = self.data()
		self.assertEqual((data["reg_completed"], data["pq_completed"]), (1, 0))
		self.assertEqual(self.pipeline(), {"Registered": 1})

	def test_overdue_uses_the_expected_completion_date(self):
		self.add_old_rows(
			{**OLD_PQ, "gbs": "Roads", "status": "In Process", "expires_on": add_days(nowdate(), -5)},
			{**OLD_PQ, "gbs": "Ports", "status": "In Process", "expected_completion_date": add_days(nowdate(), -5)},
			{**OLD_PQ, "gbs": "Dams", "status": "Rejected", "expected_completion_date": add_days(nowdate(), -5)},
		)
		self.stage(self.approved_package(), bd_category=self.category)
		data = self.data()
		self.assertEqual((data["overdue_actions"], data["due_next_14"]), (1, 1))
		self.assertEqual([row["action_status"] for row in data["priority_actions"]], ["Overdue", "Due This Week"])

	def test_action_shows_the_task_stage_apart_from_the_client_pipeline(self):
		package = self.approved_package()
		project = self.stage(package, "PQ Project")
		self.stage(package, "RFQ Invitation")
		action = next(row for row in self.data()["priority_actions"] if row["task_id"] == project.name)
		self.assertEqual((action["stage"], action["pipeline"]), ("PQ Project", "RFQ"))

	def test_old_follow_up_makes_open_work_stale(self):
		follow_ups = json.dumps([{"follow_up_date": add_days(nowdate(), -40), "feedback": "Called"}])
		self.add_old_rows({**OLD_PQ, "gbs": "Roads", "status": "In Process", "follow_ups": follow_ups})
		self.assertEqual(self.data()["management_attention"]["stale_followup"], 1)

	def test_owner_performance(self):
		package = self.approved_package()
		self.close(self.stage(package, bd_category=self.category, owner=self.omar))
		self.stage(package, owner=self.omar)
		self.add_old_rows({**OLD_PQ, "gbs": "Roads", "status": "Not Started"})
		owners = {row["name"]: row for row in self.data()["owner_performance"]}
		self.assertEqual(list(owners), ["BD Test omar", "BD Test sara", "Not assigned"])
		omar = owners["BD Test omar"]
		self.assertEqual((omar["assigned"], omar["pq_completed"], omar["completion_pct"]), (2, 1, 50.0))
		self.assertEqual(self.data(assigned_to=self.omar.name)["stage_rows"], 2)

	def test_same_work_and_sub_tasks_add_nothing(self):
		self.add_old_rows({**OLD_PQ, "gbs": "Civil", "status": "Completed"})
		task = self.stage(self.approved_package(), bd_category=self.category)
		base.make("Task", subject="Bank letter", type="BD", parent_task=task.name, bd_assignee=self.omar.name)
		data = self.data()
		self.assertEqual((data["stage_rows"], data["pq_completed"]), (2, 0))

	def test_date_filters_use_the_new_dates(self):
		self.stage(self.approved_package(), bd_category=self.category)
		self.assertEqual(self.data(from_date=nowdate(), to_date=nowdate())["stage_rows"], 2)
		self.assertEqual(self.data(activity_month=getdate().strftime("%B"))["stage_rows"], 2)
		self.assertEqual(self.data(to_date=add_days(nowdate(), -1))["stage_rows"], 0)

	def test_tab_lists_the_rows_the_cards_count(self):
		self.add_old_rows({**OLD_PQ, "gbs": "Roads", "status": "In Process"})
		self.close(self.stage(self.approved_package(), bd_category=self.category))
		tab = {"period_type": "Yearly", "year": getdate().year, "all_years": 1, "subsidiary_company": self.subsidiary.name}
		for filters in (
			{},
			{"opportunity_stage": "Qualified"},
			{"opportunity_stage": "PQ"},
			{"pq_status": "In Process"},
			{"registration_status": "Qualified"},
			{"assigned_to": self.sara.name},
			{"client_category": self.category},
		):
			with self.subTest(filters=filters):
				self.assertEqual(len(execute({**tab, **filters})[1]), self.data(**filters)["stage_rows"])

	def test_business_request_tab_follows_the_page_filters(self):
		has_priority = frappe.get_meta("Business Request").has_field("custom__priority")
		march = self.request(
			request_date="2026-03-10", request_category=self.category, **({"custom__priority": "High"} if has_priority else {})
		)
		may = self.request(request_date="2026-05-10", planned_date="2026-06-01")

		def found(**filters):
			_columns, rows = business_request_insights.execute({"customer": self.client.name, **filters})
			return {row.name for row in rows}

		self.assertEqual(found(), {march, may})
		self.assertEqual(found(request_category=self.category), {march})
		self.assertEqual(found(priority="High"), {march} if has_priority else set())
		self.assertEqual(found(activity_month="May"), {may})
		self.assertEqual(found(request_from="2026-04-01"), {may})
		self.assertEqual(found(request_to="2026-03-10"), {march})
		self.assertEqual(found(request_from="2026-03-10", request_to="2026-05-10"), {march, may})
		self.assertEqual(found(planned_from="2026-05-01"), {may})
		self.assertEqual(found(planned_to="2026-05-01"), set())

	def test_status_filter_offers_the_new_statuses(self):
		options = get_filter_options()
		for key in ("registration_statuses", "pq_statuses"):
			self.assertIn("Under Qualification", options[key])
			self.assertEqual(len(options[key]), len(set(options[key])))

	def test_user_without_task_access_sees_old_rows_and_a_message(self):
		add_permission("Subsidairy Company", "BD User")
		self.add_old_rows({**OLD_PQ, "gbs": "Roads", "status": "In Process"})
		self.register()
		user = base.make_user("viewer")
		user.set("roles", [])
		user.add_roles("BD User", "Sales User")
		frappe.set_user(user.name)
		data = self.data()
		self.assertEqual(data["stage_rows"], 1)
		self.assertIn("do not have access", data["message"])
