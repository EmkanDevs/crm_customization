# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

"""Rules a BD stage Task must pass before it is saved (FDD section 5)."""

import frappe
from frappe import _
from frappe.utils import getdate, nowdate

from crm_customization.crm_customization.bd import stage_rules as rules
from crm_customization.crm_customization.bd.stage_queries import get_registration_task

# What a stage is. Changing any of these would rewrite history.
FIXED_FIELDS = (
	"type",
	"parent_task",
	"bd_stage",
	"bd_registration",
	"bd_gbs",
	"bd_category",
	"bd_checklist",
)


class StageValidator:
	def __init__(self, doc, before=None):
		self.doc = doc
		self.before = before
		self.errors = []

	def run(self):
		if self.before:
			self._check_fixed_fields()
		else:
			self._check_new_stage()

		self._check_status()
		self._set_completed_on()
		self._check_reason()
		if rules.rules_enforced():
			self._check_expected_date()
			self._check_positive_close()
		self._check_projects()
		self._check_follow_ups()

		if self.errors:
			frappe.throw(self.errors, title=_("Cannot save this stage"), as_list=True)

	# Structure

	def _check_new_stage(self):
		doc = self.doc
		if doc.bd_stage not in rules.STAGES:
			frappe.throw(_("Select a BD Stage."))
		if not doc.bd_owner:
			frappe.throw(_("BD Owner is required."))
		if doc.bd_stage == rules.REGISTRATION:
			self._check_new_registration()
		else:
			self._check_new_package_stage()

	def _check_new_registration(self):
		doc = self.doc
		doc.bd_gbs = doc.bd_category = None
		if not doc.bd_registration:
			frappe.throw(_("BD Registration is required."))
		if get_registration_task(doc.bd_registration):
			frappe.throw(_("{0} already has its Registration Task.").format(doc.bd_registration))

	def _check_new_package_stage(self):
		doc = self.doc
		if not doc.bd_gbs:
			frappe.throw(_("BD GBS is required for {0}.").format(_(doc.bd_stage)))

		# Locked so two first Prequalifications cannot both set the category.
		package = frappe.db.get_value(
			"BD GBS", doc.bd_gbs, ["registration", "category"], as_dict=True, for_update=True
		)
		if doc.bd_registration and doc.bd_registration != package.registration:
			frappe.throw(_("{0} does not belong to {1}.").format(doc.bd_gbs, doc.bd_registration))
		doc.bd_registration = package.registration

		# The client confirmed there is no order between package stages.
		is_first_prequalification = doc.bd_stage == rules.PREQUALIFICATION and not package.category
		if not is_first_prequalification:
			doc.bd_category = None
		elif not doc.bd_category:
			frappe.throw(_("Category is required on the first Prequalification of a GBS."))

	def _check_fixed_fields(self):
		for fieldname in FIXED_FIELDS:
			if (self.before.get(fieldname) or None) != (self.doc.get(fieldname) or None):
				label = self.doc.meta.get_label(fieldname)
				frappe.throw(_("{0} cannot be changed on a BD stage Task.").format(_(label)))

		kept = {row.name for row in self.doc.bd_documents}
		if any(row.name not in kept for row in self.before.bd_documents):
			frappe.throw(_("Required documents cannot be removed from a BD stage."))

	# Status and dates

	def _check_status(self):
		if self.doc.bd_status not in rules.STATUSES:
			frappe.throw(_("Select a valid BD Status."))

	def _set_completed_on(self):
		doc = self.doc
		if doc.bd_status not in rules.POSITIVE:
			doc.bd_completed_on = None
			return
		doc.bd_completed_on = doc.bd_completed_on or nowdate()
		if getdate(doc.bd_completed_on) > getdate():
			self.errors.append(_("Completed On cannot be in the future."))
		if doc.exp_start_date and getdate(doc.bd_completed_on) < getdate(doc.exp_start_date):
			self.errors.append(_("Completed On cannot be before Date Received."))

	def _check_reason(self):
		if self.doc.bd_status in rules.NEEDS_REASON and not self.doc.bd_reason:
			self.errors.append(_("Reason is required for {0}.").format(_(self.doc.bd_status)))

	def _check_expected_date(self):
		if self.doc.bd_status in rules.OPEN and not self.doc.exp_end_date:
			self.errors.append(_("Expected Completion Date is required while the stage is open."))

	def _check_positive_close(self):
		doc = self.doc
		if doc.bd_status not in rules.POSITIVE:
			return
		if doc.bd_stage != rules.RFQ_INVITATION and not doc.bd_expires_on:
			self.errors.append(_("Expires On is required to close this stage."))

		missing = [row.required_check for row in doc.bd_documents if not row.completed]
		if missing:
			self.errors.append(_("Documents not ticked: {0}").format(", ".join(missing)))

		open_sub_tasks = 0 if doc.is_new() else frappe.db.count(
			"Task", {"parent_task": doc.name, "status": ("not in", ("Completed", "Cancelled"))}
		)
		if open_sub_tasks:
			self.errors.append(_("{0} sub-task(s) are still open.").format(open_sub_tasks))

	# Child tables

	def _check_projects(self):
		if self.doc.bd_stage != rules.RFQ_INVITATION and self.doc.bd_projects:
			self.errors.append(_("Projects can be added only to an RFQ Invitation."))
		for row in self.doc.bd_projects:
			awarded = row.award_status == "Awarded"
			if awarded and not (row.contract_value and row.source):
				self.errors.append(
					_("Project row {0}: Contract Value and Source are required when Awarded.").format(row.idx)
				)
			if row.source == "Subcontract" and not row.main_contractor:
				self.errors.append(
					_("Project row {0}: Main Contractor is required for a Subcontract.").format(row.idx)
				)

	def _check_follow_ups(self):
		authors = {row.name: row.added_by for row in self.before.bd_follow_ups} if self.before else {}
		for row in self.doc.bd_follow_ups:
			row.added_by = authors.get(row.name) or frappe.session.user
			row.follow_up_date = row.follow_up_date or nowdate()
			if row.party != "Internal":
				row.department = None
			elif not row.department:
				self.errors.append(
					_("Follow-up row {0}: Department is required for an Internal follow-up.").format(row.idx)
				)
