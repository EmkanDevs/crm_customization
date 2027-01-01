"""Business Development & Registration Executive Dashboard.

Every number, chart, table page and export comes from the same filtered list of
`bd.achievement_rows`, so they always agree.
"""

import base64
import json
import re
from collections import Counter

import frappe
from frappe import _
from frappe.utils import add_months, cint, get_first_day, getdate, today

from crm_customization.crm_customization.bd import stage_rules as rules
from crm_customization.crm_customization.bd.achievement_rows import MANUAL, TASK, get_achievements
from crm_customization.crm_customization.bd.report_rows import can_read_stages

ACHIEVEMENTS_PAGE_SIZE = 20

_PLAIN_NUMBER = re.compile(r"^-?\d+(\.\d+)?$")
_EQUAL_FILTERS = ("year", "month", "company", "client", "sections", "owner", "source")


@frappe.whitelist(methods=["GET", "POST"])
def get_dashboard_data(filters: str | dict | None = None) -> dict:
    filters = _normalize_filters(filters)
    rows = _filtered(filters)
    companies = _breakdown(rows, "company")
    clients = _breakdown(rows, "client")
    sections = Counter(row.sections for row in rows)

    return {
        "total_achievements": len(rows),
        "companies_supported": len(companies),
        "clients_covered": len(clients),
        "top_client": _top(clients, "client"),
        "top_company": _top(companies, "company"),
        "registrations": sections[rules.REGISTRATION],
        "qualifications": sections[rules.PREQUALIFICATION],
        "pq_projects": sections[rules.PQ_PROJECT],
        "rfq_invitations": sections[rules.RFQ_INVITATION],
        "vendor_nos": len({row.vendor_no for row in rows if row.vendor_no}),
        "peak_month": _peak_month(rows),
        "monthly_trend": _monthly_trend(rows, filters.get("from_date"), filters.get("to_date")),
        "company_breakdown": companies,
        "client_breakdown": clients,
        "owner_breakdown": _breakdown(rows, "owner_name", label="owner"),
        "sector_breakdown": _sector_breakdown(rows),
        "quarter_view": _quarter_view(rows),
        "sections_breakdown": _breakdown(rows, "sections"),
        "achievements": _table_rows(rows[:ACHIEVEMENTS_PAGE_SIZE]),
        "achievements_total": len(rows),
        "achievements_page_size": ACHIEVEMENTS_PAGE_SIZE,
        "message": ""
        if can_read_stages()
        else _("Achievements from BD Tasks are not shown, because you do not have access to them."),
    }


@frappe.whitelist(methods=["GET", "POST"])
def get_achievements_page(filters: str | dict | None = None, page: int = 1) -> list[dict]:
    """One page of the achievements table for the current filters."""
    start = (max(cint(page), 1) - 1) * ACHIEVEMENTS_PAGE_SIZE
    return _table_rows(_filtered(_normalize_filters(filters))[start : start + ACHIEVEMENTS_PAGE_SIZE])


@frappe.whitelist(methods=["GET", "POST"])
def export_records(filters: str | dict | None = None) -> dict:
    """The filtered achievements as an Excel file, in base64 so the page can download it."""
    from frappe.utils.xlsxutils import make_xlsx

    fields = (
        "date", "year", "company", "client", "achievement", "sections", "owner_name", "source", "name",
        "vendor_no", "sector",
    )
    rows = [[
        "Date", "Year", "Company", "Client", "Achievement", "Section", "Owner", "Source", "Task / Record ID",
        "Vendor No.", "Sector",
    ]]
    for row in _table_rows(_filtered(_normalize_filters(filters))):
        rows.append([_safe_cell(row[field] or "") for field in fields])

    xlsx_file = make_xlsx(rows, "BD Achievement Records")
    return {
        "content": base64.b64encode(xlsx_file.getvalue()).decode("utf-8"),
        "filename": "BD Achievement Records.xlsx",
    }


@frappe.whitelist(methods=["GET", "POST"])
def get_filter_options() -> dict:
    rows = get_achievements()
    options = {field: _values(rows, field) for field in ("company", "client")}
    options["year"] = sorted(_values(rows, "year"), reverse=True)
    # The four stages are always there. Other typed sections come after them.
    options["sections"] = list(dict.fromkeys([*rules.STAGES, *_values(rows, "sections")]))
    options["sector"] = sorted({sector for row in rows for sector in row.sectors})
    owners = {row.owner: row.owner_name for row in rows if row.owner}
    options["owner"] = [
        {"value": user, "label": name} for user, name in sorted(owners.items(), key=lambda owner: owner[1].lower())
    ]
    options["source"] = [{"value": TASK, "label": _("BD Task")}, {"value": MANUAL, "label": _("Manual record")}]
    return options


# Filters


def _normalize_filters(filters):
    if isinstance(filters, str):
        filters = json.loads(filters)
    filters = dict(filters or {})
    filters["year"] = filters.get("year") or filters.get("fiscal_year")
    filters["sections"] = filters.get("sections") or filters.get("section")
    return {key: value for key, value in filters.items() if value}


def _filtered(filters):
    from_date = getdate(filters["from_date"]) if filters.get("from_date") else None
    to_date = getdate(filters["to_date"]) if filters.get("to_date") else None

    def matches(row):
        if any(filters.get(field) and str(row[field] or "") != str(filters[field]) for field in _EQUAL_FILTERS):
            return False
        if filters.get("sector") and filters["sector"] not in row.sectors:
            return False
        if (from_date or to_date) and not row.date:
            return False
        return not (from_date and row.date < from_date) and not (to_date and row.date > to_date)

    return [row for row in get_achievements() if matches(row)]


# Numbers and charts


def _breakdown(rows, field, label=None):
    counts = Counter(row[field] for row in rows if row[field])
    return [{label or field: value, "count": count} for value, count in counts.most_common()]


def _top(breakdown, field):
    return {"name": breakdown[0][field], "count": breakdown[0]["count"]} if breakdown else {"name": "N/A", "count": 0}


def _peak_month(rows):
    months = Counter(f"{row.month} {row.year}" for row in rows if row.month and row.year)
    return months.most_common(1)[0][0] if months else "N/A"


def _monthly_trend(rows, from_date=None, to_date=None):
    """Count per month. With no date filter it shows the last 24 months, ending this month."""
    end = get_first_day(to_date or today())
    month = get_first_day(from_date) if from_date else add_months(end, -23)
    counts = Counter(get_first_day(row.date) for row in rows if row.date)
    trend = []
    while month <= end:
        trend.append({"month": month.strftime("%b '%y"), "count": counts[month]})
        month = add_months(month, 1)
    return trend


def _sector_breakdown(rows):
    counts = Counter(sector for row in rows for sector in row.sectors)
    return [{"sector": sector, "count": count} for sector, count in counts.most_common()]


def _quarter_view(rows):
    """Quarters in the order of time. Records without a date come last."""
    counts = Counter((str(row.year or ""), row.quarter or "") for row in rows)
    ordered = sorted(counts.items(), key=lambda item: (not item[0][1], *item[0]))
    return [
        {"quarter": f"{quarter or 'Unscheduled'} {year}".strip(), "count": count} for (year, quarter), count in ordered
    ]


# Rows


def _table_rows(rows):
    return [{**row, "sector": ", ".join(row.sectors)} for row in rows]


def _values(rows, field):
    return sorted({str(row[field]) for row in rows if row[field]}, key=str.lower)


def _safe_cell(value):
    """Stop spreadsheet programs from running text that starts like a formula."""
    if (
        isinstance(value, str)
        and value[:1] in ("=", "+", "-", "@", "\t", "\r")
        and not _PLAIN_NUMBER.match(value)
    ):
        return "'" + value
    return value
