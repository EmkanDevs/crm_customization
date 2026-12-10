import frappe

# Indexes the CRM Change Summary report needs on the core Version table.
VERSION_INDEXES = (
	["ref_doctype", "creation"],  # all changes for a DocType in a date range
	["ref_doctype", "docname"],  # changes for one document
	["owner"],  # optional User filter
)


def add_version_indexes():
	"""Run after every migrate. add_index skips indexes that already exist."""
	for fields in VERSION_INDEXES:
		frappe.db.add_index("Version", fields)
