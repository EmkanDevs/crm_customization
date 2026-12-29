# Copyright (c) 2026, Finbyz and contributors
# For license information, please see license.txt

"""Excel template and reader for the BD uploads. Knows columns, not BD rules."""

import base64
import binascii
from dataclasses import dataclass, field
from datetime import date, datetime
from io import BytesIO
from zipfile import BadZipFile, ZipFile

import frappe
import openpyxl
from frappe import _
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.utils.exceptions import InvalidFileException
from openpyxl.worksheet.datavalidation import DataValidation

MAX_ROWS = 200
MAX_FILE_BYTES = 5 * 1024 * 1024
# An .xlsx is a zip, so a small file can unpack to gigabytes.
MAX_UNPACKED_BYTES = 20 * 1024 * 1024
# One cell far outside the table would make the reader walk millions of empty cells.
MAX_SHEET_ROWS = 10_000
MAX_SHEET_COLUMNS = 100
MAX_DATA_LENGTH = 140

DATA_SHEET = "Data"
GUIDE_SHEET = "How to fill"
LISTS_SHEET = "Lists"

# The month is a word, so 05-01 and 01-05 cannot be mixed up on the sheet.
DATE_FORMAT = "dd-mmm-yyyy"
TYPED_DATE_FORMATS = ("%Y-%m-%d", "%Y-%m-%d %H:%M:%S", "%d-%m-%Y", "%d/%m/%Y", "%d.%m.%Y", "%d-%b-%Y")

HEADER_FILL = PatternFill("solid", fgColor="1D4ED8")
REQUIRED_FILL = PatternFill("solid", fgColor="B91C1C")


@dataclass
class Column:
	fieldname: str
	label: str
	help: str
	kind: str = "text"  # text, long_text, date or choice
	required: bool = False
	# {what the sheet shows: what is saved}
	choices: dict = field(default_factory=dict)


@dataclass
class Row:
	number: int
	values: dict
	shown: list
	errors: list
	warnings: list


# Template


def build_template(columns: list[Column], target: str) -> str:
	"""Return the .xlsx as base64. `target` says which record the file was made for."""
	workbook = openpyxl.Workbook()
	data = workbook.active
	data.title = DATA_SHEET
	data.freeze_panes = "A2"
	lists = workbook.create_sheet(LISTS_SHEET)
	_fill_guide(workbook.create_sheet(GUIDE_SHEET, 1), columns, target)

	for index, column in enumerate(columns, start=1):
		letter = get_column_letter(index)
		header = data.cell(1, index, column.label)
		header.font = Font(bold=True, color="FFFFFF")
		header.fill = REQUIRED_FILL if column.required else HEADER_FILL
		data.column_dimensions[letter].width = 34 if column.kind in ("choice", "long_text") else 20

		cells = f"{letter}2:{letter}{MAX_ROWS + 1}"
		if column.kind == "date":
			_add_date_rule(data, cells)
		elif column.kind == "choice" and column.choices:
			for number, choice in enumerate(column.choices, start=1):
				_write_text(lists.cell(number, index), choice)
			_add_list_rule(data, cells, f"{LISTS_SHEET}!${letter}$1:${letter}${len(column.choices)}")
		else:
			# Text, so Excel keeps 00123 as it was typed.
			for (cell,) in data[cells]:
				cell.number_format = "@"

	lists.sheet_state = "hidden"
	output = BytesIO()
	workbook.save(output)
	return base64.b64encode(output.getvalue()).decode()


def _fill_guide(sheet, columns, target):
	sheet.append([_("Made for"), ""])
	_write_text(sheet["B1"], target)
	sheet.append([])
	sheet.append([_("Fill the Data sheet, one row each, at most {0} rows. Red headings are required.").format(MAX_ROWS)])
	sheet.append([_("An upload only adds new rows. It never changes the rows that are already there.")])
	sheet.append([])
	sheet.append([_("Column"), _("Required"), _("What to write")])
	for column in columns:
		sheet.append([column.label, _("Yes") if column.required else "", column.help])
	for cell in (sheet["A1"], *sheet[6]):
		cell.font = Font(bold=True)
	for letter, width in (("A", 28), ("B", 34), ("C", 90)):
		sheet.column_dimensions[letter].width = width
	for (cell,) in sheet[f"C7:C{sheet.max_row}"]:
		cell.alignment = Alignment(wrap_text=True, vertical="top")


def _write_text(cell, value):
	"""A name that starts with = must stay a name, not become a formula."""
	cell.value = ILLEGAL_CHARACTERS_RE.sub("", str(value))
	cell.data_type = "s"


def _add_date_rule(sheet, cells):
	rule = DataValidation(type="date", operator="greaterThan", formula1="36526", allow_blank=True)
	rule.showErrorMessage = True
	rule.error = _("Write a date, for example 28-Dec-2026.")
	sheet.add_data_validation(rule)
	rule.add(cells)
	for (cell,) in sheet[cells]:
		cell.number_format = DATE_FORMAT


def _add_list_rule(sheet, cells, source):
	rule = DataValidation(type="list", formula1=source, allow_blank=True)
	rule.showErrorMessage = True
	rule.error = _("Pick a value from the list.")
	sheet.add_data_validation(rule)
	rule.add(cells)


# Reader


def read_rows(dataurl: str, columns: list[Column]) -> tuple[list[Row], str]:
	"""Return the filled rows, and the record the template was made for."""
	lines, target = _read_workbook(dataurl)
	positions = _find_columns(lines[0] if lines else (), columns)
	rows = []
	for number, cells in enumerate(lines[1:], start=2):
		if all(_text(cell) == "" for cell in cells):
			continue
		if len(rows) == MAX_ROWS:
			frappe.throw(_("The file has more than {0} rows. Split it into smaller files.").format(MAX_ROWS))
		rows.append(_read_row(number, cells, columns, positions))
	if not rows:
		frappe.throw(_("The file has no filled rows. Fill the {0} sheet and upload it again.").format(DATA_SHEET))
	return rows, target


def _read_workbook(dataurl):
	"""The lines of the data sheet, and the record the template was made for."""
	content = _decode(dataurl)
	try:
		_check_unpacked_size(content)
		# Read-only mode streams the cells, so errors in the file can also appear while reading.
		workbook = openpyxl.load_workbook(BytesIO(content), data_only=True, read_only=True)
		sheet = workbook[DATA_SHEET] if DATA_SHEET in workbook.sheetnames else workbook.worksheets[0]
		target = str(workbook[GUIDE_SHEET]["B1"].value or "") if GUIDE_SHEET in workbook.sheetnames else ""
		return _read_lines(sheet), target
	except (BadZipFile, InvalidFileException, KeyError, IndexError, ValueError, OSError, SyntaxError):
		frappe.throw(_("This is not a valid .xlsx file. Download the template and fill it."))


def _decode(dataurl):
	try:
		content = base64.b64decode(dataurl.split(",", 1)[-1], validate=True)
	except (binascii.Error, ValueError):
		content = b""
	if len(content) > MAX_FILE_BYTES:
		frappe.throw(_("The file is too large."))
	return content


def _check_unpacked_size(content):
	with ZipFile(BytesIO(content)) as archive:
		if sum(entry.file_size for entry in archive.infolist()) > MAX_UNPACKED_BYTES:
			frappe.throw(_("The file is too large."))


def _read_lines(sheet):
	# The size written in the file may be wrong.
	sheet.reset_dimensions()
	lines = []
	for cells in sheet.iter_rows(values_only=True, max_col=MAX_SHEET_COLUMNS):
		if len(lines) == MAX_SHEET_ROWS:
			frappe.throw(
				_("The sheet has cells below row {0}. Delete the empty rows under your data and upload again.").format(
					MAX_SHEET_ROWS
				)
			)
		lines.append(cells)
	return lines


def _find_columns(header, columns):
	"""{fieldname: position}. Columns may be moved, but not renamed or removed."""
	found = {_text(cell).casefold(): position for position, cell in enumerate(header) if _text(cell)}
	missing = [column.label for column in columns if column.label.casefold() not in found]
	if missing:
		frappe.throw(
			_("Columns not found: {0}. Download the template again and fill it.").format(", ".join(missing))
		)
	known = {column.label.casefold() for column in columns}
	unknown = [_text(cell) for cell in header if _text(cell) and _text(cell).casefold() not in known]
	if unknown:
		frappe.throw(
			_("Columns not in the template: {0}. Remove them and upload again.").format(
				frappe.utils.escape_html(", ".join(unknown))
			)
		)
	return {column.fieldname: found[column.label.casefold()] for column in columns}


def _read_row(number, cells, columns, positions):
	row = Row(number, {}, [], [], [])
	for column in columns:
		position = positions[column.fieldname]
		cell = cells[position] if position < len(cells) else None
		row.shown.append(_shown(cell))
		text = _text(cell)
		if not text:
			row.values[column.fieldname] = None
			if column.required:
				row.errors.append(_("{0} is missing.").format(column.label))
			continue
		try:
			row.values[column.fieldname] = _convert(cell, text, column)
		except ValueError as error:
			row.values[column.fieldname] = None
			row.errors.append(str(error))
	return row


def _convert(cell, text, column):
	if column.kind == "date":
		return _to_date(cell, text, column)
	if column.kind == "choice":
		return _to_choice(text, column)
	if column.kind == "text" and len(text) > MAX_DATA_LENGTH:
		raise ValueError(_("{0} is longer than {1} characters.").format(column.label, MAX_DATA_LENGTH))
	return text


def _to_date(cell, text, column):
	if isinstance(cell, datetime):
		return cell.date()
	if isinstance(cell, date):
		return cell
	for date_format in TYPED_DATE_FORMATS:
		try:
			return datetime.strptime(text, date_format).date()
		except ValueError:
			continue
	raise ValueError(_("{0}: {1} is not a date. Write it like 28-Dec-2026.").format(column.label, text))


def _to_choice(text, column):
	"""Accept what the list shows, or the saved value itself, such as an email."""
	wanted = text.casefold()
	for shown, saved in column.choices.items():
		if wanted in (shown.casefold(), str(saved).casefold()):
			return saved
	raise ValueError(_("{0}: {1} is not in the list.").format(column.label, text))


def _text(cell):
	if cell is None:
		return ""
	if isinstance(cell, float) and cell.is_integer():
		cell = int(cell)
	return str(cell).strip()


def _shown(cell):
	return cell.strftime("%d-%m-%Y") if isinstance(cell, date) else _text(cell)
