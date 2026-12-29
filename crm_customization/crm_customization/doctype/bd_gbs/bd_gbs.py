# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

import frappe
from frappe import _
from frappe.model.document import Document

from crm_customization.crm_customization.bd import stage_rules as rules
from crm_customization.crm_customization.bd.gbs_projects import check_new_links
from crm_customization.crm_customization.bd.stage_queries import get_registration_task


class BDGBS(Document):
	def validate(self):
		self.gbs = (self.gbs or "").strip()
		if self.is_new():
			self.category = None
			self._check_registration_is_approved()
		else:
			# Only the first Prequalification may set it.
			self.category = self.get_db_value("category")
		self._check_duplicate()
		check_new_links(self)

	def _check_registration_is_approved(self):
		if get_registration_task(self.registration, "bd_status") not in rules.POSITIVE:
			frappe.throw(_("A GBS can be added only after the registration is Completed or Qualified."))

	def _check_duplicate(self):
		filters = {"registration": self.registration, "gbs": self.gbs, "name": ("!=", self.name or "")}
		if frappe.db.exists("BD GBS", filters):
			frappe.throw(
				_("GBS {0} already exists in {1}.").format(self.gbs, self.registration),
				frappe.DuplicateEntryError,
			)


def on_doctype_update():
	frappe.db.add_unique("BD GBS", ["registration", "gbs"], "unique_registration_gbs")
