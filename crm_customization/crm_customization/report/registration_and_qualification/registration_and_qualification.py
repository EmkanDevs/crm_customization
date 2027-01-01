"""Registration and Qualification report.

Data is sourced from the shared canonical dataset so that this report and the
Business Development Management Dashboard always agree on:
  * Registration Status  (child.registration_status)
  * PQ Status            (child.status)
  * opportunity stage    (derived exclusive stage)
  * Business Request     (explicit link only)
  * priority             (row value or explicit-link value)

It shows the old Task Registered rows and the new BD stage Tasks together, from
the same list as the dashboard.
"""

from collections import Counter

import frappe
from frappe import _
from frappe.utils import getdate

from crm_customization.crm_customization.bd import stage_rules as rules
from crm_customization.crm_customization.bd.combined_rows import NEW, get_combined_rows
from crm_customization.crm_customization.bd.report_rows import can_read_stages
from crm_customization.crm_customization.page.alessa_management_bd.alessa_bd_common import is_all

_CAT_GROUP_1 = ("GBS", "9COM", "9CAT")

# Shown as they are, for old and new tasks.
_TASK_DETAILS = (
    "task_id", "gbs", "owner_name", "request_raised_date", "date_received",
    "expected_completion_date", "submission_date", "completed_on", "expires_on",
)


def execute(filters=None):
    filters = _report_filters(filters)

    period_type = filters.get("period_type")
    year = filters.get("year")
    if not period_type or not year:
        return get_columns([]), [], None, None, []

    year = int(year)
    periods = get_periods(period_type, year)
    columns = get_columns(periods)
    data = get_data(filters, periods, period_type, year)
    message = None if can_read_stages() else _("New BD Tasks are not shown, because you do not have access to them.")
    return columns, data, message, None, get_report_summary(data)


def _report_filters(filters):
    """The Client filter is named `vendor` on screen, which the shared filters read as Vendor No."""
    filters = frappe._dict(filters or {})
    client = filters.pop("vendor", None)
    if client:
        filters.customer = client
    for key in ("customer", "subsidiary_company", "client_category"):
        if is_all(filters.get(key)):
            filters.pop(key, None)
    # Applied here: the shared filters would compare `stage` with the pipeline stage.
    filters.bd_stage = filters.pop("stage", None)
    return filters


def get_periods(period_type, year):
    if period_type == "Monthly":
        return [
            ("jan", f"Jan {year}", 1), ("feb", f"Feb {year}", 2), ("mar", f"Mar {year}", 3),
            ("apr", f"Apr {year}", 4), ("may", f"May {year}", 5), ("jun", f"Jun {year}", 6),
            ("jul", f"Jul {year}", 7), ("aug", f"Aug {year}", 8), ("sep", f"Sep {year}", 9),
            ("oct", f"Oct {year}", 10), ("nov", f"Nov {year}", 11), ("dec", f"Dec {year}", 12),
        ]
    if period_type == "Quarterly":
        return [
            ("q1", f"Q1 {year}", (1, 3)), ("q2", f"Q2 {year}", (4, 6)),
            ("q3", f"Q3 {year}", (7, 9)), ("q4", f"Q4 {year}", (10, 12)),
        ]
    if period_type == "Yearly":
        return [(str(year), str(year), year)]
    return []


def get_columns(periods):
    columns = [
        {"label": _("Source"), "fieldname": "source", "fieldtype": "Data", "width": 80},
        {"label": _("Task ID"), "fieldname": "task_id", "fieldtype": "Data", "width": 150},
        {"label": _("Company"), "fieldname": "company", "fieldtype": "Link", "options": "Subsidairy Company", "width": 160},
        {"label": _("Business Request"), "fieldname": "business_request", "fieldtype": "Link", "options": "Business Request", "width": 150},
        {"label": _("Request Date"), "fieldname": "request_date", "fieldtype": "Date", "width": 120},
        {"label": _("Client"), "fieldname": "client", "fieldtype": "Link", "options": "Customer", "width": 180},
        {"label": _("Vendor No"), "fieldname": "vendor_no", "fieldtype": "Data", "width": 140},
        {"label": _("BD Task"), "fieldname": "bd_task", "fieldtype": "Data", "width": 220},
        {"label": _("Registration"), "fieldname": "reg", "fieldtype": "Check", "width": 100},
        {"label": _("Registration Status"), "fieldname": "registration_status", "fieldtype": "Data", "width": 180},
        {"label": _("PQ"), "fieldname": "pq", "fieldtype": "Check", "width": 80},
        {"label": _("PQ Project"), "fieldname": "pq_project", "fieldtype": "Check", "width": 120},
        {"label": _("GBS / 9COM / 9CAT"), "fieldname": "cat_group_1", "fieldtype": "Check", "width": 160},
        {"label": _("CPA / Others"), "fieldname": "cat_group_2", "fieldtype": "Check", "width": 140},
        {"label": _("Status"), "fieldname": "status", "fieldtype": "Data", "width": 150},
        {"label": _("Pipeline Stage"), "fieldname": "stage", "fieldtype": "Data", "width": 140},
        {"label": _("BD Stage"), "fieldname": "bd_stage", "fieldtype": "Data", "width": 140},
        {"label": _("GBS"), "fieldname": "gbs", "fieldtype": "Data", "width": 140},
        {"label": _("Owner"), "fieldname": "owner_name", "fieldtype": "Data", "width": 150},
        {"label": _("Request Raised Date"), "fieldname": "request_raised_date", "fieldtype": "Date", "width": 150},
        {"label": _("Date Received"), "fieldname": "date_received", "fieldtype": "Date", "width": 120},
        {"label": _("Expected Completion Date"), "fieldname": "expected_completion_date", "fieldtype": "Date", "width": 180},
        {"label": _("Submission Date"), "fieldname": "submission_date", "fieldtype": "Date", "width": 130},
        {"label": _("Completed On"), "fieldname": "completed_on", "fieldtype": "Date", "width": 120},
        {"label": _("Expires On"), "fieldname": "expires_on", "fieldtype": "Date", "width": 120},
    ]
    for key, label, _value in periods:
        columns.append({"label": label, "fieldname": key, "fieldtype": "Check", "width": 100})
    if periods:
        columns.append({"label": _("Counted In"), "fieldname": "counted_in", "fieldtype": "Data", "width": 120})
    return columns


def get_rows(filters):
    return [
        row
        for row in get_combined_rows(filters)
        if (not filters.bd_stage or row["raw_stage"] == filters.bd_stage)
        and (not filters.status or row["status"] == filters.status)
    ]


def _in_year(row, year):
    """Work closed in this year, and work that was already there and has no closing date."""
    if row["source"] == NEW and row["status"] in rules.CLOSED:
        # Completed On is empty on unsuccessful work.
        closed = row["completed_on"] or row["submission_date"] or row["date_received"]
        return not closed or getdate(closed).year == year
    started = row.get("date_received") or row.get("request_raised_date") or row.get("request_date")
    return not started or getdate(started).year <= year


def _counted_in(row, period_date):
    """Explains the period columns: the month of the tick, or why there is none."""
    if period_date:
        return period_date.strftime("%b %Y")
    if row["status"] in rules.OPEN:
        return _("Still open")
    if row["status"] in rules.NEGATIVE:
        return _("Not successful")
    return _("No date")


def get_data(filters, periods, period_type, year):
    data = []

    for row in get_rows(filters):
        # The dashboard tab asks for all years, as its cards count all of them.
        if not filters.all_years and not _in_year(row, year):
            continue
        category = row.get("counted_category", row.get("client_category")) or ""
        is_cat_1 = 1 if category in _CAT_GROUP_1 else 0
        registration_flag = row.get("registration_flag") or ""
        pq_flag = row.get("pq_flag") or ""

        report_row = {
            "source": _(row["source"]),
            "is_task": row["source"] == NEW,
            "company": row.get("subsidiary_company"),
            "business_request": row.get("business_request"),
            "request_date": row.get("request_date"),
            "client": row.get("client"),
            "vendor_no": row.get("vendor_no"),
            "bd_task": row.get("scope"),
            "reg": 1 if registration_flag and registration_flag not in ("No", "Pending") else 0,
            "registration_status": row.get("registration_status"),
            "pq": 1 if pq_flag == "Yes" else 0,
            "pq_project": 1 if (row.get("pq_project_flag") == "Yes") else 0,
            "cat_group_1": is_cat_1,
            "cat_group_2": 1 if (category and not is_cat_1) else 0,
            "status": row.get("status"),
            "stage": row.get("opportunity_stage"),
            "bd_stage": row.get("raw_stage"),
            **{field: row.get(field) for field in _TASK_DETAILS},
        }

        # Work counts in the month it was completed. Old rows have no such date.
        period_date = row.get("completed_on")
        report_row["counted_in"] = _counted_in(row, period_date)
        if period_date:
            for key, _label, value in periods:
                if period_type == "Monthly":
                    if period_date.month == value and period_date.year == year:
                        report_row[key] = 1
                elif period_type == "Quarterly":
                    start, end = value
                    if start <= period_date.month <= end and period_date.year == year:
                        report_row[key] = 1
                elif period_type == "Yearly":
                    if period_date.year == year:
                        report_row[key] = 1

        data.append(report_row)

    return data


def get_report_summary(data):
    if not data:
        return []

    # By BD Stage, so the stage cards add up to Total Tasks. The Yes flags of old rows can overlap.
    stages = Counter(row["bd_stage"] if row["bd_stage"] in rules.STAGES else None for row in data)

    return [
        {"value": len(data), "label": _("Total Tasks"), "indicator": "Blue"},
        {"value": stages[rules.REGISTRATION], "label": _("Registrations"), "indicator": "Blue"},
        {"value": stages[rules.PREQUALIFICATION], "label": _("Prequalifications"), "indicator": "Orange"},
        {"value": stages[rules.PQ_PROJECT], "label": _("PQ Projects"), "indicator": "Purple"},
        {"value": stages[rules.RFQ_INVITATION], "label": _("RFQ Invitations"), "indicator": "Green"},
        {"value": stages[None], "label": _("No Stage"), "indicator": "Yellow"},
        {"value": sum(row["cat_group_1"] for row in data), "label": _("GBS/9COM/9CAT"), "indicator": "Cyan"},
        {"value": sum(row["cat_group_2"] for row in data), "label": _("CPA/Others"), "indicator": "Purple"},
    ]
