# Copyright (c) 2026, Finbyz and Contributors
# See license.txt

import base64
from io import BytesIO

import frappe
from frappe.utils import add_days, get_first_day, getdate, nowdate
from openpyxl import load_workbook

from crm_customization.crm_customization.doctype.bd_registration import test_bd_registration as base
from crm_customization.crm_customization.page.bd_achievements import bd_achievements as page


class TestBDAchievements(base.FrappeTestCase):
	@classmethod
	def setUpClass(cls):
		super().setUpClass()
		frappe.db.set_single_value("BD Settings", {"enforce_rules": 0, "phase": "1"})
		cls.sara = base.make_user("sara")
		cls.omar = base.make_user("omar")
		cls.category = base.make("BD Request Category", bd_request_category="BD Test 9COM").name
		cls.subsidiary = base.make("Subsidairy Company", subsidairy_company="BD Test Gulf Works")
		cls.client = base.make_customer("BD Test Northstar")
		cls.sector = base.make("Sector", sector="BD Test Sector").name
		for section in ("PQ", "Registration", "PQ Project"):
			if not frappe.db.exists("Section", section):
				base.make("Section", section=section)

	setUp = base.TestBDRegistration.setUp
	tearDown = base.TestBDRegistration.tearDown
	register = base.TestBDRegistration.register
	approved_package = base.TestBDRegistration.approved_package

	def close(self, task, status="Qualified", **values):
		if task.bd_stage == "RFQ Invitation":
			values = {"bd_expires_on": None, **values}
		return base.TestBDRegistration.close(self, task, status, **values)

	def stage(self, package, stage="Prequalification", owner=None, **values):
		return base.TestBDRegistration.stage(self, package, stage, owner, **values)

	def won(self, package, stage="Prequalification", owner=None, **values):
		return self.close(self.stage(package, stage, owner, **values))

	def record(self, section="PQ", date=None, **values):
		date = getdate(date)
		if not frappe.db.exists("Fiscal Year", str(date.year)):
			frappe.get_doc(
				{
					"doctype": "Fiscal Year", "name": str(date.year), "year": str(date.year),
					"year_start_date": f"{date.year}-01-01", "year_end_date": f"{date.year}-12-31",
				}
			).db_insert()
		return base.make(
			"BD Achievements",
			company=self.subsidiary.name, client=self.client.name, sections=section, date=date,
			year=str(date.year), quarter=f"Q{(date.month + 2) // 3}", achievement=f"Typed {section}", **values,
		)

	def data(self, **filters):
		return page.get_dashboard_data({"company": self.subsidiary.name, **filters})

	def five_wins(self):
		package = self.approved_package()
		self.won(package, bd_category=self.category)
		self.won(package)
		self.won(package, "PQ Project")
		self.won(package, "RFQ Invitation")
		return package

	def test_client_example_gives_five_achievements(self):
		package = self.five_wins()
		self.stage(package)
		data = self.data()
		self.assertEqual(data["total_achievements"], 5)
		self.assertEqual(
			[data[key] for key in ("registrations", "qualifications", "pq_projects", "rfq_invitations")], [1, 2, 1, 1]
		)
		self.assertEqual(data["owner_breakdown"], [{"owner": "BD Test sara", "count": 5}])
		self.assertEqual(data["monthly_trend"][-1]["count"], 5)

	def test_saving_again_and_sub_tasks_add_nothing(self):
		package = self.approved_package()
		task = self.stage(package, bd_category=self.category)
		sub_task = base.make("Task", subject="Bank letter", type="BD", parent_task=task.name, bd_assignee=self.omar.name)
		sub_task.db_set("status", "Completed")
		self.close(task).save()
		self.assertEqual(self.data()["total_achievements"], 2)

	def test_reopened_task_leaves_the_count(self):
		task = self.won(self.approved_package(), bd_category=self.category)
		self.assertEqual(self.data()["total_achievements"], 2)
		task.reload()
		task.update({"bd_status": "In Process"})
		task.save()
		self.assertEqual(self.data()["total_achievements"], 1)

	def test_changed_completed_on_moves_the_month(self):
		last_month = add_days(get_first_day(nowdate()), -5)
		self.won(self.approved_package(), bd_category=self.category, exp_start_date=add_days(last_month, -5))
		task = frappe.get_last_doc("Task", {"bd_stage": "Prequalification"})
		task.update({"bd_completed_on": last_month})
		task.save()
		found = self.data(year=str(last_month.year), month=last_month.strftime("%B"))
		self.assertEqual([row["name"] for row in found["achievements"]], [task.name])
		self.assertEqual(self.data(from_date=str(get_first_day(nowdate())))["total_achievements"], 1)

	def test_failed_stage_is_not_an_achievement(self):
		task = self.stage(self.approved_package(), bd_category=self.category)
		reason = frappe.get_all("Delay Reason", pluck="name", limit=1)[0]
		self.close(task, "Rejected", bd_reason=reason)
		self.assertEqual(self.data()["total_achievements"], 1)

	def test_cancelled_and_reopened_task_gets_its_credit_back(self):
		task = self.won(self.approved_package(), bd_category=self.category)
		reason = frappe.get_all("Delay Reason", pluck="name", limit=1)[0]
		for status, total in (("Cancelled", 1), ("In Process", 1), ("Qualified", 2)):
			self.close(task, status, bd_reason=reason if status == "Cancelled" else None)
			self.assertEqual(self.data()["total_achievements"], total, status)

	def test_manual_record_of_the_same_work_is_counted_once(self):
		self.record("PQ", sector=[{"sector": self.sector}])
		self.record("PQ")
		self.record("PQ", date="2024-05-10")
		self.assertEqual(self.data()["qualifications"], 3)
		self.won(self.approved_package(), bd_category=self.category)
		data = self.data()
		# One Task takes one of the two records of this month. The old one stays.
		self.assertEqual((data["total_achievements"], data["qualifications"]), (4, 3))
		self.assertEqual(self.data(source="Manual")["total_achievements"], 2)
		# The Task keeps the sector that was typed in.
		self.assertEqual([row["source"] for row in self.data(sector=self.sector)["achievements"]], ["Task"])

	def test_quarters_are_in_the_order_of_time(self):
		for date in ("2024-11-10", "2024-02-10", "2023-05-10", "2024-02-11"):
			self.record("PQ", date=date)
		quarters = [(row["quarter"], row["count"]) for row in self.data()["quarter_view"]]
		self.assertEqual(quarters, [("Q2 2023", 1), ("Q1 2024", 2), ("Q4 2024", 1)])

	def test_filters_do_not_bring_a_replaced_record_back(self):
		self.record("PQ")
		self.won(self.approved_package(), bd_category=self.category)
		self.assertEqual(self.data(source="Manual")["total_achievements"], 0)
		self.assertEqual(self.data(section="Prequalification")["total_achievements"], 1)

	def test_owner_and_section_filters(self):
		package = self.approved_package()
		self.won(package, bd_category=self.category, owner=self.omar)
		self.won(package, "RFQ Invitation")
		self.assertEqual(self.data(owner=self.omar.name)["total_achievements"], 1)
		self.assertEqual([r["sections"] for r in self.data(section="RFQ Invitation")["achievements"]], ["RFQ Invitation"])
		options = page.get_filter_options()
		self.assertIn("RFQ Invitation", options["sections"])
		self.assertIn({"value": self.omar.name, "label": "BD Test omar"}, options["owner"])

	def test_table_and_export_have_the_same_rows(self):
		self.five_wins()
		self.record("PQ Project", date="2024-05-10")
		filters = {"company": self.subsidiary.name}
		names = [row["name"] for row in page.get_achievements_page(filters)]
		self.assertEqual(len(names), 6)
		sheet = load_workbook(BytesIO(base64.b64decode(page.export_records(filters)["content"]))).active
		header, *lines = sheet.iter_rows(values_only=True)
		column = header.index("Task / Record ID")
		self.assertEqual([line[column] for line in lines], names)

	def test_typed_record_warns_about_the_task(self):
		self.record("PQ")
		self.assertFalse([m for m in frappe.get_message_log() if "already be counted" in str(m)])
		task = self.won(self.approved_package(), bd_category=self.category)
		frappe.clear_messages()
		self.record("PQ")
		self.assertIn(task.name, str(frappe.get_message_log()))

	def test_access(self):
		self.five_wins()
		self.record("PQ", date="2024-05-10")
		user = base.make_user("viewer")
		user.set("roles", [])
		user.add_roles("Sales User")
		frappe.set_user(user.name)
		self.assertRaises(frappe.PermissionError, self.data)

	def test_phase_2_counts_only_own_stages(self):
		package = self.approved_package()
		self.won(package, bd_category=self.category, owner=self.omar)
		frappe.db.set_single_value("BD Settings", "phase", "2")
		self.omar.add_roles("BD User")
		frappe.set_user(self.omar.name)
		self.assertEqual([row["owner"] for row in self.data()["achievements"]], [self.omar.name])
