// Copyright (c) 2026, Finbyz and contributors
// For license information, please see license.txt
//
// Attach button beside each required document of a stage. The file goes to the
// Task at once; the link to its document is saved with the rest of the form.

frappe.provide('crm_customization');

crm_customization.BDDocumentFiles = class {
	/** `form` is a FieldGroup or Dialog built with `field(row)` after each tick box. */
	constructor(form, stage) {
		this.form = form;
		this.stage = stage;
		(stage.checks || []).filter((row) => 'file_url' in row).forEach((row) => this.add_slot(row));
	}

	static fieldname(row) { return `files_${row.name}`; }

	/** Hidden, so the form's own values and unsaved-edit check cover the file too. */
	static field(row) {
		return { fieldname: this.fieldname(row), fieldtype: 'Small Text', hidden: 1, default: row.file_url || '' };
	}

	static picked(stage, values) {
		const files = {};
		stage.checks.forEach((row) => { files[row.name] = values[this.fieldname(row)] || ''; });
		return files;
	}

	add_slot(row) {
		const $slot = $('<div class="bdr-file"></div>');
		this.form.get_field(`checks_${row.name}`).$wrapper.addClass('bdr-document').append($slot);
		$slot.on('click', '.bdr-file-attach', () => this.upload(row, $slot));
		$slot.on('click', '.bdr-file-remove', () => this.set_file(row, $slot, ''));
		this.draw(row, $slot);
	}

	draw(row, $slot) {
		const url = this.form.get_value(this.constructor.fieldname(row));
		const label = frappe.utils.escape_html(row.label);
		if (!url) {
			$slot.html(this.stage.can_write ? `
				<button type="button" class="btn btn-xs btn-default bdr-file-attach" aria-label="${__('Attach {0}', [label])}">
					${__('Attach')}
				</button>` : '');
			return;
		}
		const name = frappe.utils.escape_html(url.split('/').pop());
		const remove = `
			<button type="button" class="btn btn-xs bdr-file-remove" title="${__('Remove file')}" aria-label="${__('Remove file of {0}', [label])}">
				${frappe.utils.icon('close', 'xs')}
			</button>`;
		$slot.html(`
			<a href="${frappe.utils.escape_html(encodeURI(url))}" target="_blank" rel="noopener" title="${name}">${name}</a>
			${this.stage.can_write ? remove : ''}`);
	}

	upload(row, $slot) {
		new frappe.ui.FileUploader({
			dialog_title: __('Attach {0}', [frappe.utils.escape_html(row.label)]),
			doctype: 'Task',
			docname: this.stage.name,
			folder: 'Home/Attachments',
			allow_multiple: false,
			allow_web_link: false,
			restrictions: { max_number_of_files: 1 },
			on_success: (file) => this.set_file(row, $slot, file.file_url),
		});
	}

	set_file(row, $slot, url) {
		return this.form.set_value(this.constructor.fieldname(row), url).then(() => this.draw(row, $slot));
	}
};
