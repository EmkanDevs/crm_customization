// Copyright (c) 2026, Finbyz and contributors
// For license information, please see license.txt
//
// The Task Registered table of a Subsidiary Company as Excel rows, and back.
//
// An upload replaces the whole table. So columns are found by their heading,
// and what the file does not hold is kept from the row with the same Serial Number.

frappe.provide('crm_customization');

crm_customization.BDTaskTableExcel = class {
	/** `columns` are { label, field, old_label }, `rows` the rows of the table now. */
	constructor(columns, rows) {
		this.columns = [...columns, { label: 'Follow-ups', field: 'follow_ups' }];
		this.rows = rows;
	}

	to_sheet() {
		const cell = (row, field) => (field === 'follow_ups' ? this.follow_ups_text(row.follow_ups) : String(row[field] ?? ''));
		return [
			['No.', ...this.columns.map((column) => column.label)],
			...this.rows.map((row, index) => [index + 1, ...this.columns.map(({ field }) => cell(row, field))]),
		];
	}

	/** Returns the new table rows, and the headings that match no column. */
	from_sheet([header = [], ...lines]) {
		const { positions, unknown } = this.find_columns(header);
		if (!('client' in positions) || !('serial_number' in positions)) {
			frappe.throw(__('The first row must have the headings Client and Serial Number. Download the table and fill that file.'));
		}
		const saved = new Map(this.rows.filter((row) => row.serial_number).map((row) => [row.serial_number, row]));
		const rows = lines
			.map((line) => (field) => String(line[positions[field]] ?? '').trim())
			.filter((read) => Object.keys(positions).some((field) => read(field)))
			.map((read, index) => {
				const serial = read('serial_number');
				const row = this.read_row(read, positions, saved.get(serial) || {});
				saved.delete(serial); // A copied row is a new task
				// The JSON column refuses an empty text
				return { ...row, follow_ups: row.follow_ups || null, idx: index + 1 };
			});
		return { rows, unknown };
	}

	find_columns(header) {
		const fields = { 'type of follow-up': 'type_of_follow_up', feedback: 'feedback' }; // In files from before the Follow-ups list
		this.columns.forEach(({ label, old_label, field }) => {
			[label, old_label].filter(Boolean).forEach((name) => { fields[name.toLowerCase()] = field; });
		});
		const positions = {};
		const unknown = [];
		header.map((label) => String(label ?? '').trim()).forEach((label, position) => {
			const field = fields[label.toLowerCase()];
			if (field) positions[field] = position;
			else if (label && label.toLowerCase() !== 'no.') unknown.push(label);
		});
		return { positions, unknown };
	}

	read_row(read, positions, saved) {
		const row = { ...saved };
		this.columns.forEach(({ field }) => {
			if (field in positions && field !== 'follow_ups') row[field] = read(field);
		});
		if ('follow_ups' in positions) {
			const text = read('follow_ups');
			if (text !== this.follow_ups_text(saved.follow_ups).trim()) row.follow_ups = this.parse_follow_ups(text);
		} else if (!saved.follow_ups) {
			row.follow_ups = crm_customization.bd_task_follow_ups_dump([
				{ type_of_follow_up: read('type_of_follow_up'), feedback: read('feedback') },
			]);
		}
		return row;
	}

	/** One line each: "2026-12-28 | Phone | Will reply next week". */
	follow_ups_text(value) {
		return crm_customization.bd_task_follow_ups_parse(value)
			.map((row) => [row.follow_up_date, row.type_of_follow_up, row.feedback]
				.map((part) => String(part || '').replace(/\s+/g, ' ')).join(' | '))
			.join('\n')
			.replace(/</g, '＜'); // The Excel writer would read < as HTML and join the lines
	}

	/** A line written in another way is kept whole, as feedback. */
	parse_follow_ups(text) {
		const rows = text.replace(/＜/g, '<').split('\n').map((line) => {
			const [, date, type, feedback] = line.match(/^\s*(\d{4}-\d{2}-\d{2})?\s*\|([^|]*)\|(.*)$/) || [];
			const type_of_follow_up = (type || '').trim();
			const is_known = feedback !== undefined
				&& (!type_of_follow_up || crm_customization.BD_TASK_FOLLOW_UP_TYPES.includes(type_of_follow_up));
			return is_known
				? { follow_up_date: date, type_of_follow_up, feedback: feedback.trim() }
				: { feedback: line.trim() };
		});
		return crm_customization.bd_task_follow_ups_dump(rows);
	}
};
