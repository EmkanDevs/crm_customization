# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

"""Fixed values and shared rules for BD stages.

Every screen, report and API must use these functions, so a changed
rule needs an edit only here.
"""

import frappe

BD_TASK_TYPE = "BD"

REGISTRATION = "Registration"
PREQUALIFICATION = "Prequalification"
PQ_PROJECT = "PQ Project"
RFQ_INVITATION = "RFQ Invitation"
STAGES = (REGISTRATION, PREQUALIFICATION, PQ_PROJECT, RFQ_INVITATION)

POSITIVE = ("Completed", "Qualified")
NEGATIVE = ("Not Qualified", "Rejected", "Cancelled")
CLOSED = POSITIVE + NEGATIVE
OPEN = (
	"Not Started",
	"In Process",
	"Under Qualification",
	"Pending Submission",
	"Pending Re-Submission",
	"Pending Approval",
	"Waiting for the Request Approval",
	"On Hold",
)
STATUSES = OPEN + CLOSED
NEEDS_REASON = ("On Hold", *NEGATIVE)

PROCESS_FLOWS = {
	REGISTRATION: "BD - Registration",
	PREQUALIFICATION: "BD - Prequalification",
	PQ_PROJECT: "BD - PQ Project",
	RFQ_INVITATION: "BD - RFQ",
}


def is_achievement(stage: str, status: str) -> bool:
	"""All four stages count. The client confirmed this, so FDD rule A1 no longer applies."""
	return stage in STAGES and status in POSITIVE


def native_status(bd_status: str) -> str:
	if bd_status in POSITIVE:
		return "Completed"
	if bd_status in NEGATIVE:
		return "Cancelled"
	return "Open"


def rules_enforced() -> bool:
	"""Whether T1 and T3 apply to this save.

	Administrator holds every role, so it does not count as a BD Manager.
	"""
	if not frappe.db.get_single_value("BD Settings", "enforce_rules"):
		return False
	return frappe.session.user == "Administrator" or "BD Manager" not in frappe.get_roles()
