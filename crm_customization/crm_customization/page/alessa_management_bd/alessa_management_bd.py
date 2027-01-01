"""Business Development Management Dashboard: server side.

Every number comes from `bd/combined_rows.py`, the same list as the
Registration and Qualification report. One row is one stage of work. A
registration is counted once for each company and client.
"""

from collections import Counter
from datetime import date, timedelta

import frappe
from frappe import _

from crm_customization.crm_customization.bd import stage_rules as rules
from crm_customization.crm_customization.bd.combined_rows import NEW, get_combined_rows, is_open, is_won, pair
from crm_customization.crm_customization.bd.report_rows import can_read_stages
from crm_customization.crm_customization.page.alessa_management_bd.alessa_bd_common import (
    PIPELINE_CATEGORIES,
    REG_VS_PQ_CATEGORIES,
    STARTED_STATUSES,
    norm,
    norm_lower,
    normalize_filters,
)

# Data-completeness fields and their display colours.
_COMPLETENESS_FIELDS = [
    ("Client Category", "client_category", "#0ea5e9"),
    ("Assigned To", "assigned_to", "#d97706"),
    ("Last Follow-up", "last_follow_up", "#8b5cf6"),
    ("Next Action", "next_action", "#8b5cf6"),
    ("Target Date", "target_date", "#10b981"),
    ("Priority", "priority", "#d97706"),
]

_ACTIVE_MONTH_COUNT = 12


@frappe.whitelist(allow_guest=False)
def get_filter_options() -> dict:
    """Return the dropdown options used by the dashboard filter bar."""
    customers = frappe.get_list(
        "Customer",
        filters={"disabled": 0},
        pluck="name",
        order_by="name asc",
        limit_page_length=0,
    )
    subsidiaries = frappe.get_list(
        "Subsidairy Company",
        fields=["subsidairy_company"],
        order_by="subsidairy_company asc",
        limit_page_length=0,
    )
    subsidiaries = sorted(
        {
            norm(row.get("subsidairy_company"))
            for row in subsidiaries
            if norm(row.get("subsidairy_company"))
        },
        key=str.lower,
    )
    categories = frappe.get_list(
        "BD Request Category",
        pluck="name",
        order_by="name asc",
        limit_page_length=0,
    )
    users = frappe.get_list(
        "User",
        filters={"enabled": 1, "user_type": "System User"},
        fields=["name", "full_name"],
        order_by="full_name asc",
        limit_page_length=0,
    )
    pq_statuses = _distinct_column(
        "Subsidairy Company Task Register", "status", parent_doctype="Subsidairy Company"
    )
    reg_statuses = _distinct_column(
        "Subsidairy Company Task Register",
        "registration_status",
        parent_doctype="Subsidairy Company",
    )

    return {
        "customers": customers,
        "subsidiaries": subsidiaries,
        "categories": categories,
        "users": users,
        # Opportunity stages are always the DERIVED exclusive stages — never raw child.stage.
        "stages": list(PIPELINE_CATEGORIES),
        "registration_statuses": _with_blank([*rules.STATUSES, *reg_statuses]),
        "pq_statuses": _with_blank([*rules.STATUSES, *pq_statuses]),
        "priorities": ["High", "Medium", "Low"],
    }


def _distinct_column(doctype, fieldname, parent_doctype=None):
    """Return sorted distinct non-empty values for a column."""
    rows = frappe.get_list(
        doctype,
        fields=[fieldname],
        parent_doctype=parent_doctype,
        limit_page_length=0,
    )
    values = {norm(row.get(fieldname)) for row in rows}
    return sorted(value for value in values if value)


def _with_blank(values):
    options = list(dict.fromkeys(v for v in values if norm(v)))
    options.append("Blank")
    return options


@frappe.whitelist(allow_guest=False)
def get_dashboard_data(filters: str | dict | None = None) -> dict:
    """Return every dashboard KPI/chart/table from one filtered canonical set."""
    filters = normalize_filters(filters)
    rows = get_combined_rows(filters)

    today = date.today()
    in_14_days = today + timedelta(days=14)
    thirty_days_ago = today - timedelta(days=30)

    registrations = _registrations(rows)
    open_rows = [row for row in rows if is_open(row)]
    targets = [row["target_date"] for row in open_rows if row["target_date"]]
    overdue_actions = sum(1 for target in targets if target < today)
    due_next_14 = sum(1 for target in targets if today <= target <= in_14_days)
    high_priority = len({row["record"] for row in open_rows if row["priority"] == "High"})
    stale_followup = sum(
        1 for row in open_rows if row["last_follow_up"] and row["last_follow_up"] < thirty_days_ago
    )

    management_attention = {
        "overdue_actions": overdue_actions,
        "due_next_14": due_next_14,
        "high_priority": high_priority,
        "stale_followup": stale_followup,
        "total_signals": overdue_actions + due_next_14 + high_priority + stale_followup,
    }

    return {
        "clients_records": len({row["record"] for row in rows}),
        "stage_rows": len(rows),
        "reg_completed": sum(1 for status in registrations.values() if is_won(status)),
        "pq_completed": sum(1 for row in rows if is_won(row["pq_result"])),
        "rfq_active": sum(1 for row in open_rows if row["raw_stage"] == rules.RFQ_INVITATION),
        "direct": sum(1 for row in rows if norm_lower(row["raw_stage"]) == "direct"),
        "overdue_actions": overdue_actions,
        "due_next_14": due_next_14,
        "high_priority": high_priority,
        "reg_pending": sum(1 for status in registrations.values() if _is_started(status)),
        "pq_pending": sum(1 for row in rows if _is_started(row["pq_result"])),
        "pipeline": {"categories": list(PIPELINE_CATEGORIES), "values": _pipeline_values(rows)},
        "reg_vs_pq": _reg_vs_pq(rows, registrations),
        "management_attention": management_attention,
        "monthly_progress": _monthly_progress(rows, today),
        "owner_performance": _owner_performance(rows, today),
        "data_completeness": _data_completeness(rows),
        "priority_actions": _priority_actions(open_rows, today, thirty_days_ago),
        "message": ""
        if can_read_stages()
        else _("New BD Tasks are not shown, because you do not have access to them."),
    }


# ---------------------------------------------------------------------------
# Section builders
# ---------------------------------------------------------------------------

def _registrations(rows):
    """{(company, client): status}. Old data repeats one registration on many rows, so the best status wins."""
    ranks = (is_won, _is_started, lambda status: status in rules.NEGATIVE, bool)

    def rank(status):
        return next((index for index, matches in enumerate(ranks) if matches(status)), len(ranks))

    best = {}
    for row in rows:
        status = row["reg_result"]
        if status is None:
            continue
        key = pair(row)
        if key not in best or rank(status) < rank(best[key]):
            best[key] = status
    return best


def _is_started(status):
    """Open work that someone has started and that is not on hold."""
    status = norm_lower(status)
    return status in STARTED_STATUSES and status != "on hold"


def _pipeline_values(rows):
    """Each record once, at its furthest stage."""
    counts = Counter({row["record"]: row["record_stage"] for row in rows}.values())
    return [counts[category] for category in PIPELINE_CATEGORIES]


def _bucket(status):
    text = norm_lower(status)
    if is_won(status):
        return "Completed"
    if text in ("in process", "under qualification"):
        return "In Process"
    if text == "on hold":
        return "On Hold"
    if text in STARTED_STATUSES:
        return "Pending"
    if text in ("rejected", "cancelled"):
        return "Rejected"
    return {"not started": "Not Started", "not qualified": "Not Qualified"}.get(text, "Blank")


def _reg_vs_pq(rows, registrations):
    registration = Counter(_bucket(status) for status in registrations.values())
    pq = Counter(_bucket(row["pq_result"]) for row in rows if row["pq_result"] is not None)
    return {
        "categories": list(REG_VS_PQ_CATEGORIES),
        "registration": [registration[category] for category in REG_VS_PQ_CATEGORIES],
        "pq": [pq[category] for category in REG_VS_PQ_CATEGORIES],
    }


def _monthly_progress(rows, today):
    keys = _trailing_months(today.replace(day=1), _ACTIVE_MONTH_COUNT)
    reg_approved = [0] * len(keys)
    pq_approved = [0] * len(keys)
    rfq_received = [0] * len(keys)

    for row in rows:
        for index, (year, month) in enumerate(keys):
            reg = row.get("registration_approval_date")
            if reg and reg.year == year and reg.month == month:
                reg_approved[index] += 1
            pq = row.get("pq_approval_date")
            if pq and pq.year == year and pq.month == month:
                pq_approved[index] += 1
            rfq = row.get("rfq_received_date")
            if rfq and rfq.year == year and rfq.month == month:
                rfq_received[index] += 1

    return {
        "months": [date(year, month, 1).strftime("%b-%Y") for year, month in keys],
        "reg_approved": reg_approved,
        "pq_approved": pq_approved,
        "rfq_received": rfq_received,
    }


def _trailing_months(end_month, count):
    """Return the last ``count`` (year, month) tuples ending at ``end_month``."""
    months = []
    year, month = end_month.year, end_month.month
    for _ in range(count):
        months.append((year, month))
        month -= 1
        if month == 0:
            month = 12
            year -= 1
    return list(reversed(months))


def _owner_performance(rows, today):
    owners = {}
    for row in rows:
        entry = owners.setdefault(
            row["assigned_to"],
            {"name": row["owner_name"] or _("Not assigned"), "assigned": 0, "rows": [], "overdue": 0},
        )
        entry["assigned"] += 1
        entry["rows"].append(row)
        if is_open(row) and row["target_date"] and row["target_date"] < today:
            entry["overdue"] += 1

    # People first. The work without an owner is always shown, as the last bar.
    ordered = sorted(owners.items(), key=lambda item: (not item[0], -item[1]["assigned"]))
    people = [entry for owner, entry in ordered if owner][:10]
    return [_with_results(entry) for entry in people + [entry for owner, entry in ordered if not owner]]


def _with_results(entry):
    rows = entry.pop("rows")
    entry["reg_completed"] = sum(1 for status in _registrations(rows).values() if is_won(status))
    entry["pq_completed"] = sum(1 for row in rows if is_won(row["pq_result"]))
    won = sum(1 for row in rows if is_won(row["status"]) or is_won(row["reg_result"]))
    entry["completion_pct"] = round(won * 100.0 / entry["assigned"], 1)
    return entry


def _data_completeness(rows):
    fields = []
    for label, key, color in _COMPLETENESS_FIELDS:
        # A registration has no category: it belongs to a package.
        expected = [
            row for row in rows if key != "client_category" or row["raw_stage"] != rules.REGISTRATION
        ]
        missing = sum(1 for row in expected if not row.get(key))
        fields.append(
            {
                "field": label,
                "missing": missing,
                "percentage": round((len(expected) - missing) * 100.0 / len(expected), 1) if expected else 0,
                "color": color,
            }
        )
    return {
        "total": len(rows),
        "total_missing": sum(field["missing"] for field in fields),
        "fields": fields if rows else [],
    }


def _priority_actions(open_rows, today, thirty_days_ago):
    actions = []
    for row in open_rows:
        target = row.get("target_date")
        days_due = (target - today).days if target else None
        priority = row.get("priority")
        last_follow_up = row.get("last_follow_up")
        next_action = row.get("next_action")

        include = (
            (days_due is not None and days_due < 0)
            or (days_due is not None and 0 <= days_due <= 14)
            or priority == "High"
            or (last_follow_up and last_follow_up < thirty_days_ago)
        )
        if not include:
            continue

        if target is None:
            action_status = "No Due Date"
        elif days_due < 0:
            action_status = "Overdue"
        elif days_due <= 7:
            action_status = "Due This Week"
        elif days_due <= 14:
            action_status = "Due Next 14 Days"
        else:
            action_status = "Upcoming"

        actions.append(
            {
                "task_id": row["task_id"] or "",
                "is_task": row["source"] == NEW,
                "client": row.get("client") or "-",
                "scope": row.get("scope") or "-",
                "owner": row["owner_name"] or "-",
                # Never fabricate a priority that does not exist on the record.
                "priority": priority or "",
                "stage": row["raw_stage"] or "",
                # The furthest stage of the client's work, not of this task.
                "pipeline": row["record_stage"],
                "registration": _shown_status(row["reg_result"]),
                "pq": _shown_status(row["pq_result"]),
                "last_followup": last_follow_up.strftime("%d %b %Y") if last_follow_up else "",
                "next_action": next_action or "",
                "target_date": target.strftime("%d %b %Y") if target else "-",
                "days_to_due": days_due if days_due is not None else "",
                "action_status": action_status,
            }
        )
    return sorted(actions, key=lambda action: (action["days_to_due"] == "", action["days_to_due"]))


def _shown_status(status):
    if status is None:
        return "N/A"
    return "Completed" if is_won(status) else (status or "Blank")


@frappe.whitelist(allow_guest=False)
def get_report_data(report_name: str, filters: str | dict | None = None) -> dict:
    """Execute a Query Report and return its tabular result."""
    filters = normalize_filters(filters)
    from frappe.desk.query_report import run

    result = run(report_name, filters)
    return {
        "columns": result.get("columns", []),
        "result": result.get("result", []),
        "report_summary": result.get("report_summary", []),
    }
