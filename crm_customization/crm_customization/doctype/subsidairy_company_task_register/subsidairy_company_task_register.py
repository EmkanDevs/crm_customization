# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

import frappe
from frappe.model.document import Document
from frappe.model.naming import make_autoname

SERIAL_SERIES = "BD-Task-.#####"


class SubsidairyCompanyTaskRegister(Document):
	pass


def next_serial_number():
	"""Next BD Task serial, e.g. BD-Task-00001."""
	return make_autoname(SERIAL_SERIES)


def set_serial_numbers(parent_doc):
	"""Give every task row of the parent a unique Serial Number.

	Covers every table field that uses this child DocType (the main
	`task_registered` table and the hidden `custom_task_register` one).

	Rows keep the number they already have. A row with no number, or with a
	number already used by another row (in this document or in another
	Subsidiary Company), gets the next number in the series. Rows of the
	same parent are not treated as clashes, because the BD Control Center
	re-sends rows without their row name and Frappe re-creates them.
	"""
	seen = set()
	rows = []
	for df in parent_doc.meta.get_table_fields():
		if df.options == "Subsidairy Company Task Register":
			rows.extend(parent_doc.get(df.fieldname) or [])
	taken = _serials_used_elsewhere(rows, parent_doc.name)
	for row in rows:
		serial = (row.get("serial_number") or "").strip()
		if serial and serial not in seen and serial not in taken:
			row.serial_number = serial
		else:
			row.serial_number = next_serial_number()
		seen.add(row.serial_number)


def _serials_used_elsewhere(rows, parent_name):
	"""Serials of these rows that belong to another parent. One query for all rows."""
	serials = {(row.get("serial_number") or "").strip() for row in rows}
	serials.discard("")
	if not serials:
		return set()
	return set(
		frappe.get_all(
			"Subsidairy Company Task Register",
			filters={"serial_number": ("in", list(serials)), "parent": ("!=", parent_name or "")},
			pluck="serial_number",
		)
	)
