# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

"""Links from one GBS to the ERPNext Projects it became.

A link adds no Task, bid or achievement, and removing it leaves the Project.
"""

import frappe
from frappe import _

from crm_customization.crm_customization.bd import stage_rules as rules


@frappe.whitelist(methods=["POST"])
def link_project(gbs: str, project: str) -> None:
	_add(frappe.get_doc("BD GBS", gbs), project)


@frappe.whitelist(methods=["POST"])
def create_project(
	gbs: str,
	project_name: str,
	expected_start_date: str | None = None,
	expected_end_date: str | None = None,
) -> str:
	"""A new Project of this Subsidiary and Client, linked to the GBS."""
	package = frappe.get_doc("BD GBS", gbs)
	package.check_permission("write")
	check_stages_finished(gbs)

	project = frappe.new_doc("Project")
	project.update(
		{
			"project_name": project_name,
			"customer": package.client,
			"project_company": package.subsidiary_company,
			"expected_start_date": expected_start_date or None,
			"expected_end_date": expected_end_date or None,
		}
	)
	project.insert()
	_add(package, project.name)
	return project.name


@frappe.whitelist(methods=["POST"])
def unlink_project(gbs: str, project: str) -> None:
	package = frappe.get_doc("BD GBS", gbs)
	package.linked_projects = [row for row in package.linked_projects if row.project != project]
	package.save()


def get_project_links(package) -> dict:
	"""The linked Projects. One the user may not read shows its ID only."""
	return {
		"rows": _describe([row.project for row in package.linked_projects]),
		"block_reason": block_reason(package.name),
		"can_create": frappe.has_permission("Project", "create"),
	}


def get_linked_projects(packages) -> dict:
	"""The linked Projects of many GBS, by GBS."""
	links = frappe.get_all(
		"BD GBS Linked Project",
		{"parenttype": "BD GBS", "parent": ("in", packages or [""])},
		["parent", "project"],
		order_by="idx asc",
	)
	projects = {row["name"]: row for row in _describe([link.project for link in links])}
	return {name: [projects[link.project] for link in links if link.parent == name] for name in packages}


def check_new_links(package) -> None:
	"""Rules for the rows added in this save. Links that exist stay, whatever happens to the stages."""
	projects = [row.project for row in package.linked_projects]
	duplicate = next((name for name in projects if projects.count(name) > 1), None)
	if duplicate:
		frappe.throw(_("Project {0} is already linked to this GBS.").format(duplicate), frappe.DuplicateEntryError)

	before = package.get_doc_before_save()
	linked = {row.project for row in before.linked_projects} if before else set()
	added = [name for name in projects if name not in linked]
	if added:
		check_stages_finished(package.name)
	for name in added:
		frappe.has_permission("Project", "read", doc=name, throw=True)


def check_stages_finished(gbs) -> None:
	reason = block_reason(gbs)
	if reason:
		frappe.throw(reason)


def block_reason(gbs) -> str:
	"""Empty when Projects can be linked. A rejected or cancelled stage does not block them."""
	# Every stage counts, also those the user may not see.
	filters = {"type": rules.BD_TASK_TYPE, "parent_task": ("is", "not set"), "bd_gbs": gbs}
	statuses = frappe.get_all("Task", filters, pluck="bd_status")
	if any(status in rules.OPEN for status in statuses):
		return _("Projects can be linked after every open stage of this GBS is closed.")
	if not any(status in rules.POSITIVE for status in statuses):
		return _("Projects can be linked after at least one stage is Completed or Qualified.")
	return ""


def _describe(names):
	"""One the user may not read has its ID only."""
	readable = {}
	if names and frappe.has_permission("Project", "read"):
		fields = ["name", "project_name", "customer", "status"]
		rows = frappe.get_list("Project", {"name": ("in", names)}, fields, limit_page_length=0)
		readable = {row.name: row for row in rows}
	return [{"name": name, "can_open": name in readable, **readable.get(name, {})} for name in names]


def _add(package, project):
	package.append("linked_projects", {"project": project})
	package.save()
