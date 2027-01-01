# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

from pathlib import Path

import frappe
from frappe.client import get, get_list, save
from frappe.tests.utils import FrappeTestCase
from frappe.utils import add_days, getdate, nowdate

from crm_customization.crm_customization.bd import api, gbs_projects, registration_tree, task_api
from crm_customization.setup.bd_masters import _set_defaults_once, _use_users_as_owners


class TestBDRegistration(FrappeTestCase):
	@classmethod
	def setUpClass(cls):
		super().setUpClass()
		frappe.db.set_single_value("BD Settings", {"enforce_rules": 1, "phase": "1"})
		cls.sara = make_user("sara")
		cls.omar = make_user("omar")
		cls.subsidiary = make("Subsidairy Company", subsidairy_company="BD Test Gulf Works")
		cls.client = make_customer("BD Test Northstar")

	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("bd_test")

	def tearDown(self):
		frappe.set_user("Administrator")
		frappe.db.rollback(save_point="bd_test")

	# Helpers

	def register(self, **values):
		return make(
			"BD Registration",
			**{
				"subsidiary_company": self.subsidiary.name,
				"client": self.client.name,
				"assigned_to": self.sara.name,
				"expected_completion_date": add_days(nowdate(), 10),
				**values,
			},
		)

	def approved_package(self, name="Civil"):
		registration = self.register()
		self.close(registration.get_registration_task())
		return make("BD GBS", registration=registration.name, gbs=name)

	def stage(self, package, stage="Prequalification", owner=None, **values):
		return make(
			"Task",
			subject=f"{stage} {package.gbs}",
			type="BD",
			bd_stage=stage,
			bd_gbs=package.name,
			bd_owner=(owner or self.sara).name,
			**{"exp_end_date": add_days(nowdate(), 5), **values},
		)

	def close(self, task, status="Qualified", **values):
		task.reload()
		for row in task.bd_documents:
			row.completed = 1
		task.update({"bd_status": status, "bd_expires_on": add_days(nowdate(), 365), **values})
		return task.save()

	def assertBlocked(self, text, action, *args, **kwargs):
		with self.assertRaises((frappe.ValidationError, frappe.DuplicateEntryError)) as error:
			action(*args, **kwargs)
		shown = " ".join([str(error.exception), *[str(m) for m in frappe.get_message_log()]])
		self.assertIn(text, shown)
		frappe.clear_messages()

	def open_todos(self, task):
		return frappe.get_all(
			"ToDo", {"reference_name": task.name, "status": "Open"}, pluck="allocated_to"
		)

	# Registration

	def test_first_save_creates_one_assigned_task_with_checklist(self):
		registration = self.register()
		tasks = frappe.get_all("Task", {"bd_registration": registration.name}, pluck="name")
		self.assertEqual(len(tasks), 1)

		task = registration.get_registration_task()
		self.assertEqual(len(task.bd_documents), 5)
		self.assertEqual(task.is_group, 1)
		self.assertEqual(self.open_todos(task), [self.sara.name])
		self.assertEqual(registration.reg_status, "Not Started")

	def test_copy_of_another_type_is_not_the_registration_task(self):
		registration = self.register()
		task = registration.get_registration_task()
		copy = frappe.copy_doc(task)
		copy.update({"type": None, "bd_status": "Completed"})
		copy.insert()
		# The copy is the newest match, so a lookup without the type would pick it.
		frappe.db.set_value("Task", copy.name, "modified", add_days(task.modified, 1), update_modified=False)

		self.assertEqual(registration.get_registration_task().name, task.name)
		self.assertBlocked("only after the registration", make, "BD GBS", registration=registration.name, gbs="Civil")
		registration.reload()
		registration.save()
		self.assertEqual(registration.reg_status, "Not Started")

	def test_same_pair_is_rejected(self):
		self.register()
		self.assertBlocked("already registered", self.register)

	def test_failed_task_leaves_no_registration(self):
		frappe.db.set_value("User", self.sara.name, "enabled", 0)
		frappe.db.savepoint("before_failure")
		self.assertBlocked("not an active user", self.register)
		frappe.db.rollback(save_point="before_failure")
		self.assertFalse(frappe.db.exists("BD Registration", {"client": self.client.name}))

	def test_status_and_expiry_are_copied_back(self):
		registration = self.register()
		task = self.close(registration.get_registration_task())
		registration.reload()
		self.assertEqual(registration.reg_status, "Qualified")
		self.assertEqual(getdate(registration.reg_expires_on), getdate(task.bd_expires_on))

		task.update({"bd_status": "In Process", "bd_expires_on": None})
		task.save()
		registration.reload()
		self.assertEqual(registration.reg_status, "In Process")
		self.assertIsNone(registration.reg_expires_on)
		self.assertIsNone(task.bd_completed_on)
		self.assertEqual(task.bd_is_achievement, 0)
		self.assertEqual(self.open_todos(task), [self.sara.name])

	def test_delete_removes_the_task(self):
		registration = self.register()
		task = registration.get_registration_task()
		self.assertBlocked("Delete the BD Registration", frappe.delete_doc, "Task", task.name)
		registration.delete()
		self.assertFalse(frappe.db.exists("Task", task.name))

	# Packages and repeated stages

	def test_package_needs_approved_registration_and_unique_name(self):
		registration = self.register()
		self.assertBlocked("only after the registration", make, "BD GBS", registration=registration.name, gbs="Civil")
		self.close(registration.get_registration_task())
		make("BD GBS", registration=registration.name, gbs="Civil")
		self.assertBlocked("already exists", make, "BD GBS", registration=registration.name, gbs="civil")

	def test_category_locks_and_attempts_stay_separate(self):
		package = self.approved_package()
		self.assertBlocked("Category is required", self.stage, package)
		first = self.close(self.stage(package, bd_category="9COM"))
		second = self.stage(package, owner=self.omar, bd_category="CPA")
		package.reload()
		self.assertEqual(package.category, "9COM")
		self.assertIsNone(second.bd_category)
		self.assertEqual(second.bd_assignee, self.omar.name)
		self.assertEqual(frappe.db.get_value("Task", first.name, "bd_status"), "Qualified")

	def test_package_stages_have_no_order(self):
		package = self.approved_package()
		stages = ("RFQ Invitation", "PQ Project", "RFQ Invitation", "PQ Project")
		tasks = [self.stage(package, stage, bd_status="In Process") for stage in stages]
		package.reload()
		self.assertFalse(package.category)

		self.assertBlocked("Category is required", self.stage, package)
		tasks.append(self.stage(package, bd_category="9COM", bd_status="In Process"))
		tasks.append(self.stage(package, bd_status="In Process"))
		package.reload()
		self.assertEqual(package.category, "9COM")
		self.assertEqual({task.reload().bd_status for task in tasks}, {"In Process"})

	def test_all_four_stages_count_as_achievements(self):
		package = self.approved_package()
		self.close(self.stage(package, "RFQ Invitation"), "Completed", bd_expires_on=None)
		self.close(self.stage(package, "PQ Project"), "Completed")
		first = self.stage(package, bd_category="9COM")
		sub_task = make("Task", subject="Bank letter", type="BD", parent_task=first.name)
		sub_task.status = "Completed"
		sub_task.save()
		self.close(first)
		self.close(self.stage(package))

		counted = {"bd_registration": package.registration, "bd_is_achievement": 1, "bd_completed_on": nowdate()}
		self.assertEqual(frappe.db.count("Task", counted), 5)
		self.assertEqual(frappe.db.get_value("Task", sub_task.name, "bd_is_achievement"), 0)

		first.reload()
		first.update({"bd_status": "Rejected", "bd_reason": "Missing document"})
		first.save()
		self.assertEqual(frappe.db.count("Task", counted), 4)

	def test_stage_identity_cannot_change(self):
		task = self.register().get_registration_task()
		task.bd_stage = "Prequalification"
		self.assertBlocked("cannot be changed", task.save)
		task.reload()
		task.type = None
		self.assertBlocked("cannot be changed", task.save)

	# Closing rules

	def test_positive_close_needs_documents_expiry_and_sub_tasks(self):
		task = self.register().get_registration_task()
		task.bd_status = "Completed"
		self.assertBlocked("Documents not ticked", task.save)
		self.assertBlocked("Expires On is required", self.close, task, bd_expires_on=None)

		task.reload()
		sub_task = make("Task", subject="Bank letter", type="BD", parent_task=task.name)
		self.assertBlocked("sub-task", self.close, task)
		sub_task.reload()
		sub_task.status = "Completed"
		sub_task.save()
		self.assertEqual(self.close(task).status, "Completed")

	def test_manager_is_exempt_even_with_an_open_sub_task(self):
		task = self.register().get_registration_task()
		make("Task", subject="Bank letter", type="BD", parent_task=task.name)
		self.omar_user().add_roles("BD Manager", "Projects User")
		frappe.set_user(self.omar.name)
		task.reload()
		task.bd_status = "Completed"
		task.save()
		self.assertEqual(task.status, "Completed")
		task.bd_status = "On Hold"
		self.assertBlocked("Reason is required", task.save)

	def omar_user(self):
		return frappe.get_doc("User", self.omar.name)

	def test_reason_and_completion_dates(self):
		task = self.register().get_registration_task()
		task.bd_status = "Rejected"
		self.assertBlocked("Reason is required", task.save)
		task.reload()
		task.update({"bd_status": "Rejected", "bd_reason": "Missing document"})
		task.save()
		self.assertEqual(task.status, "Cancelled")
		self.assertBlocked("future", self.close, task, bd_completed_on=add_days(nowdate(), 1))
		self.assertBlocked("before Date Received", self.close, task, bd_completed_on=add_days(nowdate(), -1))

	def test_overdue_keeps_the_business_status(self):
		task = self.register(
			date_received=add_days(nowdate(), -9), expected_completion_date=add_days(nowdate(), -1)
		).get_registration_task()
		task.bd_status = "Pending Approval"
		task.save()
		self.assertEqual((task.status, task.bd_status), ("Overdue", "Pending Approval"))
		task.exp_end_date = add_days(nowdate(), 3)
		task.save()
		self.assertEqual(task.status, "Open")

	def test_other_tasks_are_untouched(self):
		task = make("Task", subject="Ordinary task")
		self.assertFalse(task.is_group)
		self.assertFalse(task.bd_registration)

	def test_completed_by_is_set_again_after_a_reopen(self):
		task = self.register().get_registration_task()
		for user in (self.sara.name, "Administrator", self.sara.name):
			frappe.set_user(user)
			self.assertEqual(self.close(task).completed_by, user)
			self.close(task, "Cancelled", bd_reason="Missing document")
			self.assertIsNone(task.completed_by)
			self.close(task, "In Process", bd_reason=None)
			self.assertIsNone(task.completed_by)

	def test_an_edit_does_not_change_who_completed(self):
		task = self.register().get_registration_task()
		self.close(task)
		frappe.set_user(self.sara.name)
		self.assertEqual(self.close(task, "Completed").completed_by, "Administrator")

		task.db_set("completed_by", None)
		self.assertIsNone(self.close(task).completed_by)

	def test_completed_by_of_a_sub_task(self):
		task = self.register().get_registration_task()
		name = task_api.create_sub_task(task.name, "Bank letter", self.omar.name)
		for user in (self.omar.name, "Administrator"):
			frappe.set_user(user)
			for status, expected in (("Completed", user), ("Working", None)):
				task_api.save_sub_task(name, str(task_api.get_task_page(name)["task"]["modified"]), status)
				self.assertEqual(frappe.db.get_value("Task", name, "completed_by"), expected)

	# Screen API

	def test_screen_api_round_trip(self):
		created = api.create_registration(
			subsidiary_company=self.subsidiary.name,
			client=self.client.name,
			assigned_to=self.sara.name,
			expected_completion_date=add_days(nowdate(), 10),
		)
		page = api.get_registration_page(created)
		task = page["registration_task"]
		opened_at = str(task["modified"])
		self.assertEqual((task["checks_done"], task["checks_total"]), (0, 5))
		self.assertTrue(page["package_block_reason"])

		checks = [row["name"] for row in api.get_stage(task["name"])["checks"]]
		values = {"bd_status": "Completed", "bd_expires_on": add_days(nowdate(), 30)}
		api.save_stage(task["name"], opened_at, values, checks=checks)
		self.assertBlocked("changed by someone else", api.save_stage, task["name"], opened_at, values)

		opened_at = str(api.get_registration_page(created)["registration_task"]["modified"])
		api.save_registration(created, opened_at, {"bd_remarks": "Portal login shared"}, vendor_no="00123")
		self.assertEqual(frappe.db.get_value("BD Registration", created, "vendor_no"), "00123")

		package = api.create_package(created, "Civil")
		api.create_stage(package, "Prequalification", self.sara.name, add_days(nowdate(), 5), category="9COM")
		api.create_stage(package, "Prequalification", self.omar.name, add_days(nowdate(), 6))
		page = api.get_registration_page(created)
		stages = page["packages"][0]["stages"]
		self.assertEqual([row["attempt"] for row in stages], [1, 2])

		api.add_follow_up(stages[1]["name"], "External", "Client will reply", follow_up_type="Phone")
		self.assertBlocked("Department is required", api.add_follow_up, stages[1]["name"], "Internal", "Ask HSE")
		page = api.get_registration_page(created)
		self.assertEqual([row["parent"] for row in page["follow_ups"]], [stages[1]["name"]])

		counts = api.get_stage_counts(self.subsidiary.name, self.client.name)
		self.assertEqual(counts["Registration"], {"total": 1, "done": 1, "open": 0, "overdue": 0, "unsuccessful": 0})
		self.assertEqual(counts["Prequalification"]["open"], 2)

	# BD GBS and BD Tasks tabs

	def test_gbs_page_and_rename(self):
		package = self.approved_package()
		self.stage(package, bd_category="9COM")
		page = task_api.get_gbs_page(package.name)
		self.assertEqual(page["registration"].client, self.client.name)
		self.assertEqual(len(page["packages"][0]["stages"]), 1)

		opened_at = str(page["package"]["modified"])
		task_api.save_gbs(package.name, opened_at, "Civil Works")
		self.assertEqual(frappe.db.get_value("BD GBS", package.name, "gbs"), "Civil Works")
		self.assertBlocked("changed by someone else", task_api.save_gbs, package.name, opened_at, "X")

	def test_task_list_order_and_filters(self):
		package = self.approved_package()
		later = self.stage(package, bd_category="9COM")
		late = self.stage(package, owner=self.omar, exp_start_date=add_days(nowdate(), -5), exp_end_date=add_days(nowdate(), -2))
		sub_task = task_api.create_sub_task(later.name, "Bank letter", self.omar.name, add_days(nowdate(), 1))

		def listed(**filters):
			rows = task_api.get_task_list(self.subsidiary.name, self.client.name, **filters)
			return [row.name for row in rows]

		registration_task = frappe.db.get_value("Task", {"bd_registration": package.registration, "bd_stage": "Registration"})
		self.assertEqual(listed(), [late.name, sub_task, later.name, registration_task])
		self.assertEqual(listed(state="Overdue"), [late.name])
		self.assertEqual(listed(state="Closed"), [registration_task])
		self.assertEqual(listed(stage="Sub-task"), [sub_task])

		self.omar_user().add_roles("BD User", "Projects User")
		frappe.set_user(self.omar.name)
		self.assertEqual(listed(mine=1), [late.name, sub_task])

	def test_task_list_shows_the_gbs_stage_number(self):
		package = self.approved_package()
		first = self.stage(package, bd_category="9COM", exp_end_date=add_days(nowdate(), 9))
		second = self.stage(package, owner=self.omar)
		project = self.stage(package, "PQ Project")
		sub_task = task_api.create_sub_task(second.name, "Bank letter", self.omar.name)

		def numbers(**filters):
			rows = task_api.get_task_list(self.subsidiary.name, self.client.name, **filters)
			return {row.name: row.attempt for row in rows}

		listed = numbers()
		self.assertEqual([listed[task.name] for task in (first, second, project)], [1, 2, 1])
		self.assertIsNone(listed[sub_task])
		self.assertEqual(task_api.get_task_page(second.name)["task"]["attempt"], 2)

		# Filters and phase 2 hide the first one, the number stays.
		self.close(first)
		self.assertEqual(numbers(state="Open", stage="Prequalification"), {second.name: 2})
		frappe.db.set_single_value("BD Settings", "phase", "2")
		self.omar_user().add_roles("BD User", "Projects User")
		frappe.set_user(self.omar.name)
		self.assertEqual(numbers(stage="Prequalification", mine=1), {second.name: 2})
		stages = task_api.get_gbs_page(package.name)["packages"][0]["stages"]
		self.assertEqual([(row.name, row.attempt) for row in stages], [(second.name, 2)])

	def test_registration_tree(self):
		package = self.approved_package()
		done = self.stage(package, bd_category="9COM")
		late = self.stage(package, owner=self.omar, exp_start_date=add_days(nowdate(), -5), exp_end_date=add_days(nowdate(), -2))
		task_api.create_sub_task(late.name, "Bank letter", self.omar.name)
		self.close(done)

		def tree():
			return registration_tree.get_registration_tree(self.subsidiary.name, self.client.name)

		[row] = tree()
		self.assertEqual((row.name, row.reg_status, row.percent), (package.registration, "Qualified", 67))
		self.assertEqual(row.task.bd_stage, "Registration")
		self.assertEqual((row.packages[0].gbs, row.packages[0].category), ("Civil", "9COM"))
		stages = row.packages[0].stages
		self.assertEqual([(s.name, s.attempt, s.overdue, s.sub_tasks) for s in stages], [(done.name, 1, False, 0), (late.name, 2, True, 1)])

		# In phase 2 the stages of others are hidden, the percent is the same.
		frappe.db.set_single_value("BD Settings", "phase", "2")
		self.omar_user().add_roles("BD User", "Projects User")
		frappe.set_user(self.omar.name)
		[row] = tree()
		self.assertIsNone(row.task)
		self.assertEqual([s.name for s in row.packages[0].stages], [late.name])
		self.assertEqual(row.percent, 67)

	def test_sub_task_round_trip(self):
		task = self.register().get_registration_task()
		name = task_api.create_sub_task(task.name, "Bank letter", self.omar.name)
		self.assertEqual(self.open_todos(frappe._dict(name=name)), [self.omar.name])

		sub_task = task_api.get_task_page(name)["task"]
		self.assertEqual((sub_task["parent_task"], sub_task["status"]), (task.name, "Open"))
		self.assertBlocked("valid Status", task_api.save_sub_task, name, str(sub_task["modified"]), "Nonsense")
		task_api.save_sub_task(name, str(sub_task["modified"]), "Completed")

		rows = task_api.get_task_page(task.name)["sub_tasks"]
		self.assertEqual([(row.shown_status, row.state) for row in rows], [("Completed", "Closed")])

	def test_working_sub_task(self):
		task = self.register().get_registration_task()
		name = task_api.create_sub_task(task.name, "Bank letter", self.omar.name)
		frappe.set_user(self.omar.name)
		for status in ("Completed", "Working"):
			opened_at = str(task_api.get_task_page(name)["task"]["modified"])
			task_api.save_sub_task(name, opened_at, status)
			self.assertEqual(frappe.db.get_value("Task", name, "status"), status)

		self.assertIsNone(frappe.db.get_value("Task", name, "completed_on"))
		self.assertEqual(task_api.get_task_page(name)["task"]["status"], "Working")
		[mine] = task_api.get_task_list(self.subsidiary.name, self.client.name, mine=1, state="Open")
		self.assertEqual((mine.name, mine.shown_status), (name, "Working"))
		[row] = task_api.get_task_page(task.name)["sub_tasks"]
		self.assertEqual(row.shown_status, "Working")

	def test_rfq_projects(self):
		package = self.approved_package()
		rfq = self.stage(package, "RFQ Invitation").name

		def opened_at():
			return str(task_api.get_task_page(rfq)["task"]["modified"])

		values = {"project_name": "Pump House", "award_status": "Awarded"}
		self.assertBlocked("Contract Value", task_api.save_project, rfq, opened_at(), values)
		values.update({"contract_value": 1000, "source": "Direct"})
		task_api.save_project(rfq, opened_at(), values)
		row = task_api.get_task_page(rfq)["projects"][0]
		task_api.save_project(rfq, opened_at(), {**values, "contract_value": 1500}, row=row["name"])
		projects = task_api.get_task_page(rfq)["projects"]
		self.assertEqual([project["contract_value"] for project in projects], [1500])
		task_api.delete_project(rfq, opened_at(), row["name"])
		self.assertEqual(task_api.get_task_page(rfq)["projects"], [])


	def test_gbs_contact_is_optional_and_leaves_stage_owners_alone(self):
		package = self.approved_package()
		self.assertFalse(package.assigned_to)
		stage = self.stage(package, bd_category="9COM")
		opened_at = str(task_api.get_gbs_page(package.name)["package"]["modified"])
		task_api.save_gbs(package.name, opened_at, "Civil", self.omar.name)
		row = task_api.get_gbs_page(package.name)["packages"][0]
		self.assertEqual((row["assigned_to"], row["assigned_to_name"]), (self.omar.name, self.omar.full_name))
		self.assertEqual(frappe.db.get_value("Task", stage.name, "bd_owner"), self.sara.name)

		created = api.create_package(package.registration, "Electrical", self.sara.name)
		self.assertEqual(frappe.db.get_value("BD GBS", created, "assigned_to"), self.sara.name)

	def test_counts_keep_to_the_scope(self):
		self.register()
		self.register(client=make_customer("BD Test Other").name)

		def count(*scope):
			return api.get_stage_counts(*scope)["Registration"]["total"]

		self.assertEqual(count(self.subsidiary.name), 2)
		self.assertEqual(count(self.subsidiary.name, self.client.name), 1)
		self.assertEqual(count(None, "BD Test Other"), 1)

	def test_overdue_is_a_part_of_open(self):
		package = self.approved_package()
		past = {"exp_start_date": add_days(nowdate(), -5), "exp_end_date": add_days(nowdate(), -2)}
		late = self.stage(package, bd_category="9COM", bd_status="Pending Approval", **past)
		task_api.create_sub_task(late.name, "Bank letter", self.omar.name, add_days(nowdate(), -2))
		self.stage(package)
		self.stage(package, bd_status="Rejected", bd_reason="Missing document", **past)

		counts = api.get_stage_counts(self.subsidiary.name, self.client.name)["Prequalification"]
		self.assertEqual(counts, {"total": 3, "done": 0, "open": 2, "overdue": 1, "unsuccessful": 1})
		self.assertEqual(frappe.db.get_value("Task", late.name, "bd_status"), "Pending Approval")

	# Assigned To

	def test_owner_list_has_users_without_an_employee(self):
		owners = [owner["value"] for owner in api.get_owners()]
		self.assertIn(self.sara.name, owners)
		self.assertNotIn("Administrator", owners)
		self.assertFalse(frappe.db.exists("Employee", {"user_id": self.sara.name}))

	def test_old_employee_owners_become_users(self):
		employee = make(
			"Employee",
			first_name="BD Test Sara",
			company=frappe.db.get_value("Company", {}),
			gender=frappe.db.get_value("Gender", {}),
			date_of_birth="1990-01-01",
			date_of_joining="2020-01-01",
			status="Active",
			user_id=self.sara.name,
		)
		package = self.approved_package()
		task = self.stage(package, bd_category="9COM", owner=self.omar)
		frappe.db.set_value("Task", task.name, "bd_owner", employee.name)
		frappe.db.set_value("BD GBS", package.name, "assigned_to", employee.name)
		frappe.db.set_value("BD Registration", package.registration, "assigned_to", employee.name)

		for _run in range(2):
			_use_users_as_owners()
		self.assertEqual(frappe.db.get_value("Task", task.name, "bd_owner"), self.sara.name)
		self.assertEqual(frappe.db.get_value("BD GBS", package.name, "assigned_to"), self.sara.name)
		self.assertEqual(frappe.db.get_value("BD Registration", package.registration, "assigned_to"), self.sara.name)

	def test_migrate_keeps_the_settings(self):
		frappe.db.set_single_value("BD Settings", {"enforce_rules": 0, "phase": "2"})
		_set_defaults_once()
		stored = frappe.db.get_singles_dict("BD Settings")
		self.assertEqual((stored.enforce_rules, stored.phase), ("0", "2"))

		frappe.db.delete("Singles", {"doctype": "BD Settings"})
		_set_defaults_once()
		stored = frappe.db.get_singles_dict("BD Settings")
		self.assertEqual((stored.enforce_rules, stored.phase), ("1", "1"))

	# Checklist templates

	def test_changed_template_reaches_only_new_tasks_of_its_stage(self):
		package = self.approved_package()
		old = self.stage(package, "RFQ Invitation")
		old.bd_documents[0].completed = 1
		old.save()

		def labels(task):
			return [row.required_check for row in frappe.get_doc("Task", task.name).bd_documents]

		before = labels(old)
		checklist = frappe.get_doc("BD Checklist", "RFQ Invitation")
		checklist.append("documents", {"required_check": "BD test insurance"})
		checklist.save()

		new = self.stage(package, "RFQ Invitation")
		self.assertEqual(new.bd_checklist, "RFQ Invitation")
		self.assertEqual(labels(new), [*before, "BD test insurance"])
		self.assertEqual(labels(old), before)
		self.assertEqual(frappe.get_doc("Task", old.name).bd_documents[0].completed, 1)
		self.assertNotIn("BD test insurance", labels(self.stage(package, "PQ Project")))
		new.save()
		self.assertEqual(labels(new), [*before, "BD test insurance"])

		new.bd_checklist = "PQ Project"
		self.assertBlocked("cannot be changed", new.save)

	# Linked Projects

	def finished_package(self):
		package = self.approved_package()
		self.close(self.stage(package, bd_category="9COM"))
		return package.reload()

	def linked(self, package):
		return [row["name"] for row in task_api.get_gbs_page(package.name)["project_links"]["rows"]]

	def shown_on_registration(self, package):
		page = api.get_registration_page(package.registration)
		return next(row.projects for row in page["packages"] if row.name == package.name)

	def test_projects_wait_for_the_stages(self):
		package = self.approved_package()
		project = make_project("BD Test Pump House").name
		link = (gbs_projects.link_project, package.name, project)
		self.assertBlocked("at least one stage", *link)

		rejected = self.stage(package, bd_category="9COM")
		self.assertBlocked("every open stage", *link)
		self.assertBlocked("every open stage", gbs_projects.create_project, package.name, "BD Test Early")
		self.assertFalse(frappe.db.exists("Project", {"project_name": "BD Test Early"}))
		rejected.update({"bd_status": "Rejected", "bd_reason": "Missing document"})
		rejected.save()
		self.assertBlocked("at least one stage", *link)

		# A rejected attempt does not block the link once another one succeeds.
		self.close(self.stage(package))
		gbs_projects.link_project(package.name, project)
		self.assertEqual(self.linked(package), [project])

	def test_link_two_projects_and_remove_one(self):
		package = self.finished_package()
		counts = api.get_stage_counts(self.subsidiary.name)
		first = make_project("BD Test Pump House").name
		gbs_projects.link_project(package.name, first)
		second = gbs_projects.create_project(package.name, "BD Test Substation")
		self.assertEqual(self.linked(package), [first, second])
		shown = self.shown_on_registration(package)
		self.assertEqual([row["project_name"] for row in shown], ["BD Test Pump House", "BD Test Substation"])
		other = api.create_package(package.registration, "BD Test Other", self.omar.name)
		self.assertEqual(self.shown_on_registration(frappe.get_doc("BD GBS", other)), [])
		self.assertBlocked("already linked", gbs_projects.link_project, package.name, first)

		made = frappe.get_doc("Project", second)
		self.assertEqual((made.customer, made.project_company), (self.client.name, self.subsidiary.name))
		self.assertEqual(api.get_stage_counts(self.subsidiary.name), counts)

		# A new stage blocks new links only.
		self.stage(package)
		self.assertEqual(self.linked(package), [first, second])
		task_api.save_gbs(package.name, str(package.reload().modified), "Civil Works")
		self.assertBlocked("every open stage", gbs_projects.link_project, package.name, make_project("BD Test Third").name)

		gbs_projects.unlink_project(package.name, first)
		self.assertEqual(self.linked(package), [second])
		self.assertTrue(frappe.db.exists("Project", first))

	def test_project_access_is_checked(self):
		package = self.finished_package()
		mine, hidden = make_project("BD Test Mine").name, make_project("BD Test Hidden").name
		gbs_projects.link_project(package.name, hidden)
		make("User Permission", user=self.omar.name, allow="Project", for_value=mine)
		self.as_bd_user(self.omar)

		[row] = task_api.get_gbs_page(package.name)["project_links"]["rows"]
		self.assertEqual(row, {"name": hidden, "can_open": False})
		self.assertEqual(self.shown_on_registration(package), [row])
		gbs_projects.link_project(package.name, mine)
		gbs_projects.unlink_project(package.name, hidden)
		self.assertRaises(frappe.PermissionError, gbs_projects.link_project, package.name, hidden)
		self.assertEqual(self.linked(package), [mine])

	# Phase 2 access

	def as_bd_user(self, user, *roles):
		frappe.get_doc("User", user.name).add_roles("BD User", "Projects User", *roles)
		frappe.set_user(user.name)

	def test_phase_1_shares_every_task(self):
		task = self.register().get_registration_task()
		self.as_bd_user(self.omar)
		self.assertTrue(task.has_permission("write"))
		self.assertEqual(api.get_stage_counts()["Registration"]["total"] >= 1, True)

	def test_only_a_manager_deletes_a_stage(self):
		package = self.approved_package()
		task = self.stage(package, bd_category="9COM", owner=self.omar)
		ordinary = make("Task", subject="Ordinary task")
		self.as_bd_user(self.omar)
		self.assertRaises(frappe.PermissionError, frappe.delete_doc, "Task", task.name)
		frappe.delete_doc("Task", ordinary.name)

		frappe.set_user("Administrator")
		self.as_bd_user(self.sara, "BD Manager")
		frappe.delete_doc("Task", task.name)
		self.assertFalse(frappe.db.exists("Task", task.name))

	# Business Request of a Project

	def business_request(self):
		# Only the link matters here, so the other fields may stay empty.
		request = frappe.new_doc("Business Request")
		request.update({"customer": self.client.name, "subsidairy_company": self.subsidiary.name, "status": "New"})
		return request.insert(ignore_mandatory=True).name

	def request_status(self, request):
		return frappe.db.get_value("Business Request", request, "status")

	def test_project_updates_its_request_only_when_the_status_changes(self):
		request = self.business_request()
		project = make_project("BD Test Request")
		project.update({"custom_business_request": request})
		project.save()
		self.assertEqual(self.request_status(request), "On-Going")

		frappe.db.set_value("Business Request", request, "status", "Planned")
		project.reload().save()
		self.assertEqual(self.request_status(request), "Planned")
		project.update({"status": "Cancelled"})
		project.save()
		self.assertEqual(self.request_status(request), "Cancel")

	def test_a_hidden_request_cannot_be_linked_to_a_project(self):
		request = self.business_request()
		project = make_project("BD Test Hidden Request")
		self.as_bd_user(self.omar)
		self.assertFalse(frappe.has_permission("Business Request", "read", doc=request))
		project = frappe.get_doc("Project", project.name)
		project.custom_business_request = request
		self.assertRaises(frappe.PermissionError, project.save)
		self.assertEqual(self.request_status(request), "New")

	def test_phase_2_limits_people_to_their_own_tasks(self):
		package = self.approved_package()
		sara_stage = self.stage(package, bd_category="9COM")
		omar_stage = self.stage(package, owner=self.omar)
		given = task_api.create_sub_task(sara_stage.name, "Bank letter", self.omar.name)
		ordinary = make("Task", subject="Ordinary task")
		frappe.db.set_single_value("BD Settings", "phase", "2")

		self.as_bd_user(self.omar)
		seen = frappe.get_list("Task", {"bd_registration": package.registration}, pluck="name")
		self.assertCountEqual(seen, [omar_stage.name, given])
		self.assertTrue(frappe.get_list("Task", {"name": ordinary.name}))
		self.assertEqual(api.get_stage_counts(self.subsidiary.name)["Prequalification"]["total"], 1)

		page = api.get_registration_page(package.registration)
		self.assertIsNone(page["registration_task"])
		self.assertFalse(page["package_block_reason"])
		self.assertEqual([row.name for row in page["packages"][0]["stages"]], [omar_stage.name])

		with self.assertRaises(frappe.PermissionError):
			api.get_stage(sara_stage.name)
		stolen = frappe.get_doc("Task", sara_stage.name)
		stolen.update({"bd_owner": self.omar.name, "bd_assignee": self.omar.name})
		self.assertRaises(frappe.PermissionError, stolen.save)

		sub_task = task_api.get_task_page(given)["task"]
		task_api.save_sub_task(given, str(sub_task["modified"]), "Completed")
		self.assertRaises(frappe.PermissionError, self.stage, package, "RFQ Invitation", self.sara)
		self.stage(package, "RFQ Invitation", self.omar)

		frappe.set_user("Administrator")
		self.as_bd_user(self.sara, "BD Manager")
		self.assertEqual(len(frappe.get_list("Task", {"bd_registration": package.registration})), 5)

	def test_phase_2_limits_the_rows_of_a_task(self):
		package = self.approved_package()
		stages = [self.stage(package, "RFQ Invitation", owner) for owner in (self.sara, self.omar)]
		for stage in stages:
			stage.append("bd_follow_ups", {"party": "External", "feedback": "Call back"})
			stage.append("bd_projects", {"project_name": "BD Test Tower"})
			stage.save()
		names = [stage.name for stage in stages]

		def parents(doctype):
			rows = get_list(doctype, ["parent"], {"parent": ("in", names)}, parent="Task", limit_page_length=0)
			return {row.parent for row in rows}

		tables = ("BD Follow-up", "BD Checklist Document", "BD Checklist Step", "BD GBS Project")
		self.as_bd_user(self.omar)
		for table in tables:
			self.assertEqual(parents(table), set(names), table)

		frappe.db.set_single_value("BD Settings", "phase", "2")
		for table in tables:
			self.assertEqual(parents(table), {names[1]}, table)
		# The checklist itself uses the same tables, and stays readable.
		self.assertTrue(get_list("BD Checklist Step", filters={"parenttype": "BD Checklist"}, parent="BD Checklist"))

		frappe.set_user("Administrator")
		self.as_bd_user(self.sara, "BD Manager")
		self.assertEqual(parents("BD Follow-up"), set(names))

	def test_a_row_cannot_be_opened_or_changed_past_its_task(self):
		stage = self.stage(self.approved_package(), "RFQ Invitation")
		stage.append("bd_follow_ups", {"party": "External", "feedback": "Call back"})
		stage.save()
		row = stage.bd_follow_ups[0]
		self.as_bd_user(self.omar)

		# Phase 1: everyone reads it, but a change goes through the Task and its rules.
		self.assertEqual(get("BD Follow-up", row.name, parent="Task")["feedback"], "Call back")
		changed = {**row.as_dict(convert_dates_to_str=True), "added_by": self.omar.name}
		self.assertRaises(frappe.PermissionError, save, changed)

		frappe.db.set_single_value("BD Settings", "phase", "2")
		self.assertRaises(frappe.PermissionError, get, "BD Follow-up", row.name, parent="Task")
		filters = {"feedback": ("like", "Call%")}
		self.assertRaises(frappe.PermissionError, get, "BD Follow-up", filters=filters, parent="Task")

		frappe.set_user("Administrator")
		self.as_bd_user(self.sara)
		self.assertEqual(get("BD Follow-up", row.name, parent="Task")["feedback"], "Call back")

	def test_phase_2_handover_moves_the_sub_tasks(self):
		package = self.approved_package()
		stage = self.stage(package, bd_category="9COM")
		sub_task = task_api.create_sub_task(stage.name, "Bank letter", self.sara.name)
		stage.reload()
		stage.bd_owner = self.omar.name
		stage.save()
		frappe.db.set_single_value("BD Settings", "phase", "2")
		self.as_bd_user(self.omar)
		self.assertTrue(frappe.get_doc("Task", sub_task).has_permission("write"))

	# Files of the required documents

	def attach(self, task, name="cr_copy.txt"):
		content = f"BD test {task.name} {name}"
		file = make(
			"File", file_name=name, content=content, is_private=1, attached_to_doctype="Task", attached_to_name=task.name
		)
		# The rollback removes the record, not the file on disk.
		self.addCleanup(Path(file.get_full_path()).unlink, missing_ok=True)
		return file

	def save_files(self, task, files):
		task.reload()
		api.save_stage(task.name, str(task.modified), {}, files=files)
		return [row["file_url"] for row in api.get_stage(task.name)["checks"]]

	def test_each_document_keeps_its_own_file(self):
		task = self.register().get_registration_task()
		first, second = (row.name for row in task.bd_documents[:2])
		cr, vat = self.attach(task).file_url, self.attach(task, "vat.txt").file_url
		self.assertEqual(self.save_files(task, {first: cr, second: vat})[:3], [cr, vat, None])
		# A save without files leaves them, an empty value removes one.
		self.assertEqual(self.save_files(task, None)[:2], [cr, vat])
		self.assertEqual(self.save_files(task, {first: ""})[:2], [None, vat])

	def test_file_of_another_task_is_refused(self):
		package = self.approved_package()
		other = self.attach(self.stage(package, bd_category="9COM"))
		task = self.stage(package, "PQ Project")
		files = {task.bd_documents[0].name: other.file_url}
		self.assertBlocked("again", self.save_files, task, files)

	def test_file_does_not_replace_the_tick(self):
		task = self.register().get_registration_task()
		files = {row.name: self.attach(task, f"{row.idx}.txt").file_url for row in task.bd_documents}
		self.save_files(task, files)
		task.reload()
		task.update({"bd_status": "Completed", "bd_expires_on": add_days(nowdate(), 365)})
		self.assertBlocked("Documents not ticked", task.save)

	def test_more_than_five_files_fit_on_a_stage(self):
		task = self.register().get_registration_task()
		for number in range(7):
			self.attach(task, f"extra_{number}.txt")
		self.assertEqual(frappe.db.count("File", {"attached_to_name": task.name}), 7)


def make(doctype, **values):
	return frappe.get_doc({"doctype": doctype, **values}).insert()


def make_customer(name):
	return make("Customer", customer_name=name, customer_type="Company")


def make_user(name):
	email = f"bd-test-{name}@example.com"
	# A role with desk access: a website user cannot own a stage.
	roles = [{"role": "Projects User"}]
	return make("User", email=email, first_name=f"BD Test {name}", send_welcome_email=0, roles=roles)


def make_project(name):
	company = frappe.db.get_value("Company", {})
	return make("Project", naming_series="PROJ-.####", project_name=name, company=company)
