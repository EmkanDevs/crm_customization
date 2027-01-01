# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

import frappe
from frappe.desk.query_report import build_xlsx_data, run
from frappe.permissions import add_permission
from frappe.utils import add_days, getdate, nowdate

from crm_customization.crm_customization.bd.registration_tree import get_registration_tree
from crm_customization.crm_customization.doctype.bd_registration import test_bd_registration as base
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
		self.assertEqual((self.totals["Registrations"], self.totals["Prequalifications"]), (1, 2))

	def test_cards_count_each_task_once_by_its_stage(self):
		self.add_old_rows(
			# The flags of old rows say something else than the stage.
			{"stage": "Prequalification", "reg": "Yes", "p_q": "Yes", "pq_project": "Yes", "gbs": "Roads"},
			{"stage": "PQ Project"},
			{"stage": "RFQ Invitation"},
			{"status": "In Process", "p_q": "Yes"},
		)
		self.stage(self.approved_package())
		rows = self.report()
		cards = ("Registrations", "Prequalifications", "PQ Projects", "RFQ Invitations", "No Stage")
		self.assertEqual([self.totals[card] for card in cards], [1, 2, 1, 1, 1])
		self.assertEqual(self.totals["Total Tasks"], len(rows))

		self.report(stage="PQ Project")
		self.assertEqual([self.totals[card] for card in cards], [0, 0, 1, 0, 0])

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

	def test_one_new_task_replaces_one_old_row(self):
		old = {"stage": "Prequalification", "p_q": "Yes", "gbs": "Civil"}
		self.add_old_rows({**old, "status": "Completed"}, {**old, "status": "In Process"}, {**old, "status": "Rejected"})
		package = self.approved_package()
		self.stage(package)
		left = [row["status"] for row in self.report(stage="Prequalification") if not row["is_task"]]
		self.assertEqual(left, ["In Process", "Rejected"])
		# A filter must not change which old row is replaced.
		self.assertEqual([r["status"] for r in self.report(pq_status="In Process") if not r["is_task"]], ["In Process"])
		self.assertEqual([r for r in self.report(pq_status="Completed") if not r["is_task"]], [])

		self.stage(package)
		self.assertEqual([r["status"] for r in self.report() if not r["is_task"]], ["Rejected"])

	def test_year_shows_work_closed_in_it_and_open_work(self):
		self.add_old_rows(
			{"stage": "PQ Project", "status": "In Process", "date_received": "2024-03-01"},
			{"stage": "PQ Project", "status": "Completed"},
		)
		package = self.approved_package()
		self.stage(package)
		year = getdate().year
		self.assertEqual(
			[row["counted_in"] for row in self.report()],
			[getdate().strftime("%b %Y"), "Still open", "Still open", "No date"],
		)
		# Last year had neither new task. Next year only the open work is left.
		self.assertEqual([r["source"] for r in self.report(year=str(year - 1))], ["Old", "Old"])
		self.assertEqual([r["counted_in"] for r in self.report(year=str(year + 1))], ["Still open", "Still open", "No date"])
		self.assertEqual([r["counted_in"] for r in self.report(year="2023")], ["No date"])

	def test_all_years_lists_work_of_every_year(self):
		self.stage(self.approved_package())
		last_year = str(getdate().year - 1)
		self.assertEqual(self.report(year=last_year), [])
		self.assertEqual(len(self.report(year=last_year, all_years=1)), 2)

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
		self.assertEqual((row["stage"], row["counted_in"]), ("Not Started", "Not successful"))
		self.assertEqual(self.report("Yearly", year=str(getdate().year + 1)), [])

	def test_filters(self):
		self.add_old_rows({"stage": "PQ Project", "status": "In Process", "pq_project": "Yes"})
		self.stage(self.approved_package())
		self.assertEqual(len(self.report(vendor=self.client.name)), 3)
		self.assertEqual(self.report(vendor=base.make_customer("BD Test Other").name), [])
		self.assertEqual([r["source"] for r in self.report(stage="PQ Project")], ["Old"])
		self.assertEqual([r["bd_stage"] for r in self.report(status="Qualified")], ["Registration"])
		# All three rows are one company and client, and its furthest stage is PQ.
		self.assertEqual([r["source"] for r in self.report(opportunity_stage="PQ")], ["New", "New", "Old"])
		self.assertEqual(self.report(opportunity_stage="Registered"), [])
		self.assertEqual([r["bd_stage"] for r in self.report(client_category=self.category)], ["Prequalification"])

	def test_task_id_owner_and_dates(self):
		self.add_old_rows(
			{
				"stage": "Prequalification", "status": "In Process", "gbs": "Roads", "assigned_to": self.omar.name,
				"request_raised_date": "2026-01-05", "date_received": "2026-01-06",
				"expected_completion_date": "2026-02-01", "submission_date": "2026-01-20", "expires_on": "2027-01-01",
			}
		)
		task = self.stage(self.approved_package())
		task.update({"bd_request_raised_date": add_days(nowdate(), -3), "bd_submission_date": nowdate()})
		task.save()
		new, old = self.report(stage="Prequalification")
		dates = ("request_raised_date", "date_received", "expected_completion_date", "submission_date")
		self.assertEqual((new["task_id"], new["gbs"], new["owner_name"], new["is_task"]), (task.name, "Civil", "BD Test sara", True))
		self.assertEqual(
			[getdate(new[field]) for field in dates],
			[getdate(add_days(nowdate(), days)) for days in (-3, 0, 5, 0)],
		)
		self.assertRegex(old["task_id"], "^BD-Task-")
		self.assertEqual((old["gbs"], old["owner_name"], old["is_task"]), ("Roads", "BD Test omar", False))
		self.assertEqual([str(old[f]) for f in dates], ["2026-01-05", "2026-01-06", "2026-02-01", "2026-01-20"])
		self.assertEqual(str(old["expires_on"]), "2027-01-01")

	def test_totals_match_the_bd_tabs(self):
		package = self.approved_package()
		for _ in range(2):
			self.stage(package)
		tree = get_registration_tree(self.subsidiary.name)
		in_tabs = [tree[0].task.name, *[stage.name for stage in tree[0].packages[0].stages]]
		self.assertCountEqual([row["task_id"] for row in self.report()], in_tabs)

	def test_export_has_the_same_rows(self):
		self.add_old_rows({"stage": "PQ Project", "status": "In Process"})
		self.stage(self.approved_package())
		filters = {"period_type": "Yearly", "year": str(getdate().year), "subsidiary_company": self.subsidiary.name}
		data = frappe._dict(run("Registration and Qualification", filters))
		sheet, _widths = build_xlsx_data(data, [], 0, ignore_visible_idx=True)
		column = sheet[0].index("Task ID")
		self.assertEqual([line[column] for line in sheet[1:]], [row["task_id"] for row in self.report("Yearly")])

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
