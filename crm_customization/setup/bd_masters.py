# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

"""Records and Task fields the BD process needs. Safe to run on every migrate."""

import frappe
from frappe.custom.doctype.custom_field.custom_field import create_custom_fields
from frappe.custom.doctype.property_setter.property_setter import make_property_setter
from frappe.utils import cint

from crm_customization.crm_customization.bd import stage_rules as rules
from crm_customization.setup.bd_task_fields import BD_TASK_FIELDS

# Steps and documents come from the client's prototype. The client can edit
# the checklists; existing ones are never overwritten.
CHECKLISTS = {
	rules.REGISTRATION: (
		("Collect company documents", "Fill the client portal form", "Submit the registration", "Follow up the approval"),
		("CR copy", "VAT certificate", "Zakat certificate", "GOSI certificate", "Bank letter"),
	),
	rules.PREQUALIFICATION: (
		("Get the questionnaire", "Prepare the technical file", "Submit", "Answer clarifications"),
		("Company profile", "HSE manual", "ISO 9001 certificate", "Audited financial statements", "Project references"),
	),
	rules.PQ_PROJECT: (
		("Review project scope", "Prepare project file", "Submit", "Answer clarifications"),
		("Similar project experience", "Key staff CVs", "Method statement"),
	),
	rules.RFQ_INVITATION: (
		("Receive the RFQ", "Site visit", "Prepare the bid", "Submit the bid"),
		("Bid bond", "Technical proposal", "Commercial proposal"),
	),
}

MAX_FILES = 20

DELAY_REASONS = (
	"Client portal closed",
	"Missing document",
	"Waiting for client feedback",
	"Not in client scope",
	"Budget not approved",
	"Internal approval delay",
)


def setup_bd_process():
	for role in ("BD User", "BD Manager"):
		_create("Role", role, role_name=role, desk_access=1)
	_create("Task Type", rules.BD_TASK_TYPE, description="BD registration and qualification stages")
	for reason in DELAY_REASONS:
		_create("Delay Reason", reason, reason=reason)
	for stage, (steps, documents) in CHECKLISTS.items():
		_create(
			"BD Checklist",
			stage,
			stage=stage,
			steps=[{"process_step": step} for step in steps],
			documents=[{"required_check": document} for document in documents],
		)

	create_custom_fields({"Task": BD_TASK_FIELDS})
	_use_users_as_owners()
	_allow_more_files()
	make_property_setter(
		"Task", "status", "read_only_depends_on", "eval:doc.type=='BD' && !doc.parent_task", "Data"
	)
	_set_defaults_once()


def _use_users_as_owners():
	"""Assigned To was a link to Employee at first. Move those rows to the Employee's User."""
	for doctype, fieldname in (("Task", "bd_owner"), ("BD Registration", "assigned_to"), ("BD GBS", "assigned_to")):
		owners = frappe.get_all(doctype, {fieldname: ("is", "set")}, pluck=fieldname, distinct=True)
		employees = {"name": ("in", owners or [""]), "user_id": ("is", "set")}
		for employee in frappe.get_all("Employee", employees, ["name", "user_id"]):
			frappe.db.set_value(
				doctype, {fieldname: employee.name}, fieldname, employee.user_id, update_modified=False
			)


def _allow_more_files():
	"""ERPNext allows 5 files on a Task, and a BD checklist alone can need 5."""
	if 0 < cint(frappe.get_meta("Task").max_attachments) < MAX_FILES:
		make_property_setter("Task", None, "max_attachments", MAX_FILES, "Int", for_doctype=True)


def _create(doctype, name, **values):
	if not frappe.db.exists(doctype, name):
		frappe.get_doc({"doctype": doctype, "name": name, **values}).insert(ignore_permissions=True)


def _set_defaults_once():
	"""A Single has no stored default until it is first saved."""
	stored = frappe.db.get_singles_dict("BD Settings")
	for fieldname, value in (("enforce_rules", 1), ("phase", "1")):
		if fieldname not in stored:
			frappe.db.set_single_value("BD Settings", fieldname, value)
