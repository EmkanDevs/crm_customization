# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

"""The left list of the BD Registration tab: Subsidiary, client, GBS, stage."""

from collections import defaultdict

import frappe

from crm_customization.crm_customization.bd import stage_rules as rules
from crm_customization.crm_customization.bd.stage_queries import get_stages, names_of


@frappe.whitelist(methods=["GET", "POST"])
def get_registration_tree(subsidiary: str | None = None, client: str | None = None) -> list[dict]:
	"""Registrations in the order of the list, each with its Task, packages and stages."""
	scope = {"subsidiary_company": subsidiary, "client": client}
	registrations = frappe.get_list(
		"BD Registration",
		filters={key: value for key, value in scope.items() if value},
		fields=["name", "client", "subsidiary_company", "vendor_no", "reg_status"],
		order_by="subsidiary_company asc, creation asc",
		limit_page_length=0,
	)
	if not registrations:
		return []

	names = [row.name for row in registrations]
	tasks = _get_all_stages(names)
	registration_of = {task.name: task.bd_registration for task in tasks}
	stages = _group(get_stages({"bd_registration": ("in", names)}), lambda stage: registration_of[stage.name])
	packages = _group(_get_packages(names), lambda package: package.registration)
	percent = _percent_done(tasks)
	codes = names_of("Subsidairy Company", "company_abb", [row.subsidiary_company for row in registrations])
	for row in registrations:
		row.subsidiary_code = codes.get(row.subsidiary_company)
		row.percent = percent.get(row.name, 0)
		row.task = next((stage for stage in stages[row.name] if stage.bd_stage == rules.REGISTRATION), None)
		row.packages = packages[row.name]
		for package in row.packages:
			package.stages = [stage for stage in stages[row.name] if stage.bd_gbs == package.name]
	return registrations


def _get_packages(registrations):
	return frappe.get_list(
		"BD GBS",
		filters={"registration": ("in", registrations)},
		fields=["name", "registration", "gbs", "category"],
		order_by="creation asc",
		limit_page_length=0,
	)


def _get_all_stages(registrations):
	"""Hidden stages too: only their number reaches the screen, in the percentage."""
	return frappe.get_all(
		"Task",
		filters={
			"type": rules.BD_TASK_TYPE,
			"parent_task": ("is", "not set"),
			"bd_registration": ("in", registrations),
		},
		fields=["name", "bd_registration", "bd_status"],
	)


def _percent_done(tasks):
	"""Share of Completed or Qualified stages, the same figure for everyone."""
	return {
		name: round(100 * sum(row.bd_status in rules.POSITIVE for row in group) / len(group))
		for name, group in _group(tasks, lambda task: task.bd_registration).items()
	}


def _group(rows, key):
	groups = defaultdict(list)
	for row in rows:
		groups[key(row)].append(row)
	return groups
