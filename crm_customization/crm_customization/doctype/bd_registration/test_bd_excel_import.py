# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

import base64
from io import BytesIO
from zipfile import ZIP_DEFLATED, ZipFile

import frappe
import openpyxl
from frappe.utils import add_days, getdate, nowdate

from crm_customization.crm_customization.bd import excel_import, excel_sheet
from crm_customization.crm_customization.doctype.bd_registration import test_bd_registration as base


class TestBDExcelImport(base.TestBDRegistration):
	"""Files are made from the real template, so the template is tested too."""

	def setUp(self):
		super().setUp()
		self.package = self.approved_package()
		self.registration = self.package.registration

	def fill(self, template, *rows):
		book = openpyxl.load_workbook(BytesIO(base64.b64decode(template["content"])))
		sheet = book["Data"]
		labels = [cell.value for cell in sheet[1]]
		for number, row in enumerate(rows, start=2):
			for label, value in row.items():
				sheet.cell(number, labels.index(label) + 1, value)
		output = BytesIO()
		book.save(output)
		return "data:x;base64," + base64.b64encode(output.getvalue()).decode()

	def stage_file(self, *rows):
		return self.fill(excel_import.get_stage_template(self.package.name), *rows)

	def follow_up_file(self, *rows):
		return self.fill(excel_import.get_follow_up_template(self.registration), *rows)

	def row(self, stage="Prequalification", **values):
		return {
			"Stage": stage,
			"Assigned To": self.sara.name,
			"Expected Completion Date": getdate(add_days(nowdate(), 5)),
			**{key.replace("_", " "): value for key, value in values.items()},
		}

	def errors(self, result):
		return [" ".join(row["errors"]) for row in result["rows"]]

	def tasks(self):
		return frappe.get_all(
			"Task", {"bd_gbs": self.package.name}, ["*"], order_by="creation asc, name asc"
		)

	def category(self):
		return frappe.db.get_value("BD Request Category", {}, "name")

	def test_every_stage_column_reaches_its_field(self):
		reason = frappe.db.get_value("Delay Reason", {}, "name")
		file = self.stage_file(
			self.row(
				"RFQ Invitation",
				Status="On Hold",
				Reason=reason,
				Date_Received="01-12-2026",
				Submission_Date="2026-12-05",
				RFQ_No="00123",
				RFQ_Received_On=getdate("2026-12-02"),
				Remarks="First bid",
			)
		)
		self.assertEqual(excel_import.import_stages(self.package.name, file), 1)
		(task,) = self.tasks()
		self.assertEqual(
			(task.bd_stage, task.bd_owner, task.bd_status, task.bd_reason, task.bd_rfq_no, task.bd_remarks),
			("RFQ Invitation", self.sara.name, "On Hold", reason, "00123", "First bid"),
		)
		self.assertEqual(
			(task.exp_start_date, task.bd_submission_date, task.bd_rfq_received_on, task.exp_end_date),
			(getdate("2026-12-01"), getdate("2026-12-05"), getdate("2026-12-02"), getdate(add_days(nowdate(), 5))),
		)
		self.assertEqual(self.open_todos(task), [self.sara.name])
		self.assertEqual(frappe.db.count("BD Checklist Document", {"parent": task.name}), 3)

	def test_check_saves_nothing_and_knows_the_first_category(self):
		file = self.stage_file(self.row(Category=self.category()), self.row(Assigned_To=self.omar.name))
		result = excel_import.check_stages(self.package.name, file)
		self.assertEqual(result["error_rows"], 0, self.errors(result))
		self.assertFalse(self.tasks())
		self.assertFalse(frappe.db.get_value("BD GBS", self.package.name, "category"))

		excel_import.import_stages(self.package.name, file)
		self.assertEqual(len(self.tasks()), 2)
		self.assertEqual(frappe.db.get_value("BD GBS", self.package.name, "category"), self.category())

	def test_one_wrong_row_stops_the_whole_file(self):
		file = self.stage_file(self.row("PQ Project"), self.row())
		self.assertIn("Category is required", self.errors(excel_import.check_stages(self.package.name, file))[1])
		self.assertBlocked("nothing was saved", excel_import.import_stages, self.package.name, file)
		self.assertFalse(self.tasks())

	def test_wrong_values_are_named(self):
		file = self.stage_file(
			self.row("PQ project", Expires_On="soon"),
			self.row("PQ Project", Assigned_To="nobody@x.example"),
			self.row("PQ Project", RFQ_No="1"),
			self.row("PQ Project", Completed_On=nowdate()),
			self.row("PQ Project", Status="Rejected"),
			self.row("PQ Project", Category=self.category()),
			self.row("PQ Project", Expected_Completion_Date=getdate("2020-01-01")),
			{"Remarks": "only this"},
		)
		errors = self.errors(excel_import.check_stages(self.package.name, file))
		expected = ("not a date", "not in the list", "only for an RFQ", "only for Completed", "Reason is required",
			"only for a Prequalification", "cannot be before", "Stage is missing")
		for text, error in zip(expected, errors, strict=True):
			self.assertIn(text, error)

	def test_enforced_rules_apply_to_a_completed_row(self):
		row = self.row("PQ Project", Status="Completed", Expires_On=getdate(add_days(nowdate(), 90)))
		file = self.stage_file(row)
		self.assertIn("Documents not ticked", self.errors(excel_import.check_stages(self.package.name, file))[0])
		frappe.db.set_single_value("BD Settings", "enforce_rules", 0)
		excel_import.import_stages(self.package.name, file)
		self.assertEqual(self.tasks()[0].bd_is_achievement, 1)
		self.assertFalse(self.open_todos(self.tasks()[0]))

	def test_repeated_upload_and_other_gbs_give_a_warning(self):
		file = self.stage_file(self.row("PQ Project"))
		self.assertFalse(excel_import.check_stages(self.package.name, file)["rows"][0]["warnings"])
		excel_import.import_stages(self.package.name, file)
		self.assertTrue(excel_import.check_stages(self.package.name, file)["rows"][0]["warnings"])

		other = base.make("BD GBS", registration=self.registration, gbs="Electrical")
		self.assertIn("Civil", excel_import.check_stages(other.name, file)["note"])

	def test_follow_ups_reach_their_stage(self):
		first, second = self.stage(self.package, "PQ Project"), self.stage(self.package, "PQ Project")
		department = frappe.db.get_value("Department", {}, "name") or base.make("Department", department_name="BD Test").name
		file = self.follow_up_file(
			{"Stage": second.name, "Date": "03-12-2026", "Party": "External", "Type": "Phone", "Feedback": "Called"},
			{"Stage": first.name, "Party": "Internal", "Department": department, "Feedback": "Asked Finance"},
			{"Stage": second.name, "Party": "External", "Feedback": "Sent mail"},
		)
		result = excel_import.check_follow_ups(self.registration, file)
		self.assertEqual(result["error_rows"], 0, self.errors(result))
		self.assertFalse(frappe.db.count("BD Follow-up", {"parent": second.name}))

		excel_import.import_follow_ups(self.registration, file)
		rows = second.reload().bd_follow_ups
		self.assertEqual([row.feedback for row in rows], ["Called", "Sent mail"])
		self.assertEqual((rows[0].follow_up_date, rows[0].follow_up_type), (getdate("2026-12-03"), "Phone"))
		self.assertEqual(first.reload().bd_follow_ups[0].department, department)
		self.assertTrue(excel_import.check_follow_ups(self.registration, file)["rows"][0]["warnings"])

	def test_wrong_follow_ups_are_named(self):
		task = self.stage(self.package, "PQ Project")
		file = self.follow_up_file(
			{"Stage": task.name, "Party": "Internal", "Feedback": "x"},
			{"Stage": "TASK-OTHER", "Party": "External", "Feedback": "x"},
			{"Stage": task.name, "Party": "External"},
		)
		errors = self.errors(excel_import.check_follow_ups(self.registration, file))
		for text, error in zip(("Department is required", "not in the list", "Feedback is missing"), errors, strict=True):
			self.assertIn(text, error)

	def test_wrong_files_are_refused(self):
		for dataurl in ("data:x;base64,YWJj", "not base64 !"):
			self.assertBlocked("not a valid", excel_import.check_stages, self.package.name, dataurl)
		self.assertBlocked("no filled rows", excel_import.check_stages, self.package.name, self.stage_file())
		follow_ups = self.fill(excel_import.get_follow_up_template(self.registration), {"Feedback": "x"})
		self.assertBlocked("Columns not found", excel_import.check_stages, self.package.name, follow_ups)

	def test_files_that_would_use_up_the_server_are_refused(self):
		output = BytesIO()
		with ZipFile(output, "w", ZIP_DEFLATED) as archive:
			archive.writestr("xl/workbook.xml", b" " * (excel_sheet.MAX_UNPACKED_BYTES + 1))
		bomb = "data:x;base64," + base64.b64encode(output.getvalue()).decode()
		self.assertBlocked("too large", excel_import.check_stages, self.package.name, bomb)

		book = openpyxl.Workbook()
		book.active["XFD1048576"] = "x"
		output = BytesIO()
		book.save(output)
		far_cell = "data:x;base64," + base64.b64encode(output.getvalue()).decode()
		self.assertBlocked("below row", excel_import.check_stages, self.package.name, far_cell)

	def test_access_is_checked(self):
		file = self.stage_file(self.row("PQ Project"))
		guest = base.make_user("bd_no_role")
		guest.set("roles", [])
		guest.save()
		frappe.set_user(guest.name)
		for method in (excel_import.check_stages, excel_import.import_stages):
			self.assertRaises(frappe.PermissionError, method, self.package.name, file)
		self.assertRaises(frappe.PermissionError, excel_import.get_stage_template, self.package.name)


# The base class is here only for its helpers. Its own tests run in its own file.
for name in [name for name in dir(base.TestBDRegistration) if name.startswith("test_")]:
	setattr(TestBDExcelImport, name, None)
