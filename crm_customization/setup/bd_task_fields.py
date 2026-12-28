# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

"""Custom Fields on Task, shown only when Type is BD."""

from crm_customization.crm_customization.bd import stage_rules as rules

IS_BD = "eval:doc.type=='BD'"
IS_STAGE = "eval:doc.type=='BD' && !doc.parent_task"


def _stage_is(stage):
	return f"eval:doc.type=='BD' && doc.bd_stage=='{stage}'"


def _field(fieldname, fieldtype, label=None, **values):
	return {
		"fieldname": fieldname,
		"fieldtype": fieldtype,
		"label": label,
		"module": "Crm Customization",
		**values,
	}


def _in_order(fields, after):
	for field in fields:
		field["insert_after"] = after
		after = field["fieldname"]
	return fields


BD_TASK_FIELDS = _in_order(
	[
		_field("bd_tab", "Tab Break", "BD", depends_on=IS_BD),
		_field("bd_registration", "Link", "BD Registration", options="BD Registration", search_index=1),
		_field("bd_gbs", "Link", "BD GBS", options="BD GBS", search_index=1),
		_field("bd_stage", "Select", "Stage", options="\n".join(("", *rules.STAGES)), depends_on=IS_STAGE),
		_field("bd_status", "Select", "BD Status", options="\n".join(("", *rules.STATUSES)), depends_on=IS_STAGE),
		# Phase 1: the whole BD team works on every stage, so a User
		# Permission must not hide a colleague's Task.
		_field(
			"bd_owner",
			"Link",
			"BD Owner",
			options="User",
			mandatory_depends_on=IS_STAGE,
			ignore_user_permissions=1,
		),
		# The BD Owner on a stage, the helper on a sub-task.
		_field("bd_assignee", "Link", "Assigned To", options="User", ignore_user_permissions=1),
		_field(
			"bd_category",
			"Link",
			"Category",
			options="BD Request Category",
			depends_on=_stage_is(rules.PREQUALIFICATION),
			description="First Prequalification of a GBS only.",
		),
		_field("bd_project", "Link", "BD Project", options="Project", depends_on=_stage_is(rules.PQ_PROJECT)),
		_field("bd_rfq_no", "Data", "RFQ No", depends_on=_stage_is(rules.RFQ_INVITATION)),
		_field("bd_rfq_received_on", "Date", "RFQ Received On", depends_on=_stage_is(rules.RFQ_INVITATION)),
		_field("bd_column_break", "Column Break"),
		_field("bd_request_raised_date", "Date", "Request Raised Date", depends_on=IS_STAGE),
		_field("bd_submission_date", "Date", "Submission Date", depends_on=IS_STAGE),
		_field("bd_completed_on", "Date", "BD Completed On", depends_on=IS_STAGE),
		_field("bd_expires_on", "Date", "Expires On", depends_on=IS_STAGE),
		_field("bd_reason", "Link", "Reason", options="Delay Reason", depends_on=IS_STAGE),
		_field("bd_remarks", "Small Text", "Remarks", depends_on=IS_STAGE),
		_field("bd_is_achievement", "Check", "Is Achievement", hidden=1, read_only=1, no_copy=1),
		_field("bd_checklist_section", "Section Break", "Checklist", depends_on=IS_STAGE),
		_field("bd_checklist", "Link", "Checklist", options="BD Checklist", read_only=1, no_copy=1),
		_field("bd_documents", "Table", "Required Documents", options="BD Checklist Document"),
		_field("bd_steps", "Table", "Steps", options="BD Checklist Step"),
		_field("bd_follow_ups_section", "Section Break", "Follow-ups", depends_on=IS_STAGE),
		_field("bd_follow_ups", "Table", "Follow-ups", options="BD Follow-up"),
		_field(
			"bd_projects_section",
			"Section Break",
			"Projects",
			depends_on=_stage_is(rules.RFQ_INVITATION),
		),
		_field("bd_projects", "Table", "Projects", options="BD GBS Project"),
	],
	after="template_task",
)
