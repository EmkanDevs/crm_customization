# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

"""Excel upload of GBS stages and follow-ups.

A file is checked first, and saved only when every row is correct. The check
runs the same Task rules as a normal save, so both always agree.
"""

import re

import frappe
from frappe import _
from frappe.utils import getdate, strip_html

from crm_customization.crm_customization.bd import stage_rules as rules
from crm_customization.crm_customization.bd import task_events
from crm_customization.crm_customization.bd.api import get_owners
from crm_customization.crm_customization.bd.excel_sheet import Column, build_template, read_rows
from crm_customization.crm_customization.bd.stage_queries import get_stage_task, get_stages
from crm_customization.crm_customization.bd.stage_validator import StageValidator

PACKAGE_STAGES = tuple(stage for stage in rules.STAGES if stage != rules.REGISTRATION)
CHECK = "bd_excel_check"


# Server methods


@frappe.whitelist(methods=["GET", "POST"])
def get_stage_template(gbs: str) -> dict:
	package = _get_package(gbs)
	return _as_file(_stage_columns(), _package_label(package), f"BD Stages {package.gbs}")


@frappe.whitelist(methods=["POST"])
def check_stages(gbs: str, dataurl: str) -> dict:
	return _StageImport(gbs, dataurl).preview()


@frappe.whitelist(methods=["POST"])
def import_stages(gbs: str, dataurl: str) -> int:
	return _StageImport(gbs, dataurl).save()


@frappe.whitelist(methods=["GET", "POST"])
def get_follow_up_template(registration: str) -> dict:
	doc = _get_registration(registration)
	columns = _follow_up_columns(_stage_choices(registration))
	return _as_file(columns, _registration_label(doc), f"BD Follow-ups {doc.client}")


@frappe.whitelist(methods=["POST"])
def check_follow_ups(registration: str, dataurl: str) -> dict:
	return _FollowUpImport(registration, dataurl).preview()


@frappe.whitelist(methods=["POST"])
def import_follow_ups(registration: str, dataurl: str) -> int:
	return _FollowUpImport(registration, dataurl).save()


# Columns


def _stage_columns():
	is_rfq = _("RFQ Invitation only.")
	return [
		Column("bd_stage", _("Stage"), _("Pick from the list."), "choice", True, _same(PACKAGE_STAGES)),
		Column(
			"bd_owner",
			_("Assigned To"),
			_("Pick from the list, or write the email. This person gets the Task."),
			"choice",
			True,
			{owner["label"]: owner["value"] for owner in get_owners()},
		),
		Column(
			"bd_category",
			_("Category"),
			_("Required on the first Prequalification of the GBS. Leave it empty on all other rows."),
			"choice",
			choices=_names("BD Request Category"),
		),
		Column("bd_status", _("Status"), _("Empty means Not Started."), "choice", choices=_same(rules.STATUSES)),
		Column("exp_start_date", _("Date Received"), _("Empty means today."), "date"),
		Column("bd_submission_date", _("Submission Date"), "", "date"),
		Column("exp_end_date", _("Expected Completion Date"), _("Needed while the stage is open."), "date"),
		Column(
			"bd_completed_on",
			_("Completed On"),
			_("Only for Completed or Qualified. Empty then means today."),
			"date",
		),
		Column("bd_expires_on", _("Expires On"), _("Not used for an RFQ Invitation."), "date"),
		Column(
			"bd_reason",
			_("Reason"),
			_("Required for {0}.").format(", ".join(rules.NEEDS_REASON)),
			"choice",
			choices=_names("Delay Reason"),
		),
		Column("bd_rfq_no", _("RFQ No"), is_rfq),
		Column("bd_rfq_received_on", _("RFQ Received On"), is_rfq, "date"),
		Column("bd_remarks", _("Remarks"), "", "long_text"),
	]


def _follow_up_columns(stages):
	meta = frappe.get_meta("BD Follow-up")

	def options(fieldname):
		return _same([value for value in meta.get_field(fieldname).options.split("\n") if value])

	return [
		Column("task", _("Stage"), _("The stage this follow-up belongs to. Pick from the list."), "choice", True, stages),
		Column("follow_up_date", _("Date"), _("Empty means today."), "date"),
		Column("party", _("Party"), _("External is the client, Internal is our own team."), "choice", True, options("party")),
		Column(
			"department",
			_("Department"),
			_("Required when Party is Internal. Leave it empty for External."),
			"choice",
			choices=_names("Department"),
		),
		Column("follow_up_type", _("Type"), _("Pick from the list."), "choice", choices=options("follow_up_type")),
		Column("feedback", _("Feedback"), _("What was said or agreed."), "long_text", True),
	]


def _same(values):
	return {value: value for value in values}


def _names(doctype):
	return _same(frappe.get_list(doctype, pluck="name", order_by="name asc", limit_page_length=0))


def _stage_choices(registration):
	"""Each stage by GBS, number and Task, as the Task ID stays the same when the owner changes."""
	stages = get_stages({"bd_registration": registration})
	packages = {row.bd_gbs for row in stages if row.bd_gbs}
	names = dict(frappe.get_all("BD GBS", {"name": ("in", list(packages) or [""])}, ["name", "gbs"], as_list=True))
	choices = {}
	for row in stages:
		title = f"{names[row.bd_gbs]} / #{row.attempt} {row.bd_stage}" if row.bd_gbs else row.bd_stage
		choices[f"{title} ({row.name})"] = row.name
	return choices


# Imports


class _Import:
	"""`rows` holds every filled row, with what is wrong in it."""

	doctype = "Task"

	def __init__(self, target, columns, dataurl):
		self.columns = columns
		self.rows, made_for = read_rows(dataurl, columns)
		self.note = ""
		if made_for and made_for != target:
			self.note = _("This file was downloaded for {0}, but you are uploading it to {1}.").format(made_for, target)

	def preview(self):
		self.check()
		return {
			"columns": [column.label for column in self.columns],
			"rows": [
				{"number": row.number, "cells": row.shown, "errors": row.errors, "warnings": row.warnings}
				for row in self.rows
			],
			"note": self.note,
			"error_rows": sum(bool(row.errors) for row in self.rows),
		}

	def save(self):
		self.check()
		if any(row.errors for row in self.rows):
			frappe.throw(_("The file has errors, so nothing was saved. Upload it again to see them."))
		# One request, one transaction: an error below also removes the earlier rows.
		self.write()
		return len(self.rows)

	def check(self):
		frappe.db.savepoint(CHECK)
		self.check_rows()
		frappe.db.rollback(save_point=CHECK)

	def try_rules(self, row, check):
		"""Run document rules, and collect what they would have shown on the screen."""
		shown_before = len(frappe.local.message_log)
		try:
			check()
		except (frappe.ValidationError, frappe.PermissionError) as error:
			raised = frappe.local.message_log[shown_before:]
			messages = [message.get("message") for message in raised] or [str(error)]
			row.errors.extend(_split_messages(messages))
		finally:
			del frappe.local.message_log[shown_before:]


class _StageImport(_Import):
	def __init__(self, gbs, dataurl):
		self.package = _get_package(gbs)
		frappe.has_permission("Task", "create", throw=True)
		super().__init__(_package_label(self.package), _stage_columns(), dataurl)

	def check_rows(self):
		seen = self._saved_keys()
		for row in self.rows:
			row.errors.extend(self._unused_values(row.values))
			if not row.errors:
				self.try_rules(row, lambda row=row: self._check_stage(row.values))
			key = _stage_key(row.values)
			if key in seen:
				row.warnings.append(_("The same stage, person and dates are already there."))
			seen.add(key)

	def write(self):
		for row in self.rows:
			task = self._new_task(row.values).insert()
			# The first save assigns every Task, also one that is already closed.
			task.unassign_todo()

	def _new_task(self, values):
		task = frappe.new_doc("Task")
		task.update(
			{
				"type": rules.BD_TASK_TYPE,
				"subject": f"{values['bd_stage']} · {self.package.gbs}"[:140],
				"bd_gbs": self.package.name,
				**{fieldname: value for fieldname, value in values.items() if value},
			}
		)
		return task

	def _check_stage(self, values):
		task = self._new_task(values)
		task_events.before_insert(task)
		task_events.before_validate(task)
		if task.exp_end_date and getdate(task.exp_end_date) < getdate(task.exp_start_date):
			frappe.throw(_("Expected Completion Date cannot be before Date Received."))
		if task.bd_category:
			# The next rows see it as they will on the real save. `check` undoes this.
			frappe.db.set_value("BD GBS", self.package.name, "category", task.bd_category, update_modified=False)

	def _unused_values(self, values):
		"""Values the stage would drop. Say so, instead of losing what was typed."""
		stage, status = values["bd_stage"], values["bd_status"] or "Not Started"
		if not stage:
			return []
		errors = []
		category = frappe.db.get_value("BD GBS", self.package.name, "category")
		if values["bd_category"] and stage != rules.PREQUALIFICATION:
			errors.append(_("Category is only for a Prequalification. Leave it empty."))
		elif values["bd_category"] and category and values["bd_category"] != category:
			errors.append(_("The category of this GBS is already {0}. Leave Category empty.").format(category))
		if values["bd_completed_on"] and status not in rules.POSITIVE:
			errors.append(_("Completed On is only for Completed or Qualified."))
		if stage == rules.RFQ_INVITATION and values["bd_expires_on"]:
			errors.append(_("Expires On is not used for an RFQ Invitation."))
		if stage != rules.RFQ_INVITATION and (values["bd_rfq_no"] or values["bd_rfq_received_on"]):
			errors.append(_("RFQ No and RFQ Received On are only for an RFQ Invitation."))
		return errors

	def _saved_keys(self):
		return {_stage_key(row) for row in get_stages({"bd_gbs": self.package.name})}


class _FollowUpImport(_Import):
	def __init__(self, registration, dataurl):
		self.registration = _get_registration(registration)
		choices = _stage_choices(registration)
		super().__init__(_registration_label(self.registration), _follow_up_columns(choices), dataurl)

	def check_rows(self):
		seen = self._saved_keys()
		for row in self.rows:
			values = row.values
			values["feedback"] = strip_html(values["feedback"] or "").strip()
			if not values["feedback"] and not row.errors:
				row.errors.append(_("Feedback has no text."))
			if values["party"] == "Internal" and not values["department"]:
				row.errors.append(_("Department is required when Party is Internal."))
			if values["party"] == "External" and values["department"]:
				row.errors.append(_("Department is only for an Internal follow-up. Leave it empty."))
			key = _follow_up_key(values["task"], values)
			if key in seen:
				row.warnings.append(_("The same follow-up is already there."))
			seen.add(key)

		for name, rows in self._by_task().items():
			# A stage that cannot be saved blocks each of its rows.
			for row in rows:
				if not row.errors:
					self.try_rules(row, lambda name=name, row=row: self._check_stage(name, row))

	def write(self):
		for name, rows in self._by_task().items():
			self._add_rows(name, rows).save()

	def _by_task(self):
		groups = {}
		for row in self.rows:
			if row.values["task"]:
				groups.setdefault(row.values["task"], []).append(row)
		return groups

	def _add_rows(self, name, rows):
		stage = get_stage_task(name, "write")
		for row in rows:
			stage.append("bd_follow_ups", {key: value for key, value in row.values.items() if key != "task"})
		return stage

	def _check_stage(self, name, row):
		StageValidator(self._add_rows(name, [row]), get_stage_task(name, "write")).run()

	def _saved_keys(self):
		tasks = list(_stage_choices(self.registration.name).values())
		rows = frappe.get_all(
			"BD Follow-up",
			{"parenttype": "Task", "parent": ("in", tasks or [""])},
			["parent", "follow_up_date", "party", "feedback"],
		)
		return {_follow_up_key(row.parent, row) for row in rows}


# Helpers


def _get_package(name):
	package = frappe.get_doc("BD GBS", name)
	package.check_permission("read")
	return package


def _get_registration(name):
	registration = frappe.get_doc("BD Registration", name)
	registration.check_permission("read")
	return registration


def _package_label(package):
	return f"GBS {package.gbs} ({package.name})"


def _registration_label(registration):
	return f"{registration.client} ({registration.name})"


def _as_file(columns, target, title):
	filename = re.sub(r'[\\/:*?"<>|\r\n]+', "-", title)
	return {"content": build_template(columns, target), "filename": f"{filename}.xlsx"}


def _stage_key(row):
	dates = (row.get("exp_start_date") or getdate(), row.get("exp_end_date"))
	return (row.get("bd_stage"), row.get("bd_owner"), *(str(value or "") for value in dates), row.get("bd_rfq_no") or "")


def _follow_up_key(task, row):
	return (task, str(row.get("follow_up_date") or getdate()), row.get("party"), (row.get("feedback") or "").strip())


def _split_messages(messages):
	"""Rules may throw several reasons as one message."""
	reasons = []
	for message in messages:
		reasons.extend(frappe.parse_json(message) if str(message).startswith("[") else [message])
	return [strip_html(str(reason)) for reason in reasons]
