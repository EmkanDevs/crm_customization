# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

"""Base of the BD child tables."""

import frappe
from frappe.model.document import Document


class BDChildRow(Document):
	"""A row opened on its own. Frappe then checks only the role on the parent DocType.

	Reading follows the parent record. A change must go through the parent, or it would skip the BD rules.
	"""

	def has_permission(self, permtype="read", *, debug=False, user=None) -> bool:
		user = user or frappe.session.user
		if self.flags.ignore_permissions or self.parent_doc or user == "Administrator":
			return super().has_permission(permtype, debug=debug, user=user)
		if permtype != "read" or not self.parent:
			return False
		return frappe.has_permission(self.parenttype, "read", doc=self.parent, user=user)
