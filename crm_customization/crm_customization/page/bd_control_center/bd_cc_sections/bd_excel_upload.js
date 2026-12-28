// Copyright (c) 2026, Finbyz and contributors
// For license information, please see license.txt
//
// Excel template download, and upload with a preview. The server checks the
// file and saves all of its rows, or none.

frappe.provide('crm_customization');

crm_customization.BD_EXCEL_API = 'crm_customization.crm_customization.bd.excel_import.';

crm_customization.BDExcelUpload = class {
	/**
	 * `methods` names the server methods { template, check, save },
	 * `args` says which record the rows belong to.
	 */
	constructor({ title, methods, args, on_saved }) {
		this.title = title;
		this.methods = methods;
		this.args = args;
		this.on_saved = on_saved;
	}

	static buttons_html(prefix, attributes = '') {
		return `
			<button class="sc-add-row-btn" data-action="${prefix}-template" ${attributes}>${__('Download Template')}</button>
			<button class="sc-add-row-btn" data-action="${prefix}-upload" ${attributes}>${__('Upload')}</button>`;
	}

	call(method, args) {
		return frappe.xcall(crm_customization.BD_EXCEL_API + method, { ...this.args, ...args });
	}

	download() {
		return this.call(this.methods.template).then(({ content, filename }) => {
			const link = document.createElement('a');
			link.href = `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${content}`;
			link.download = filename;
			document.body.appendChild(link);
			link.click();
			link.remove();
		});
	}

	upload() {
		new frappe.ui.FileUploader({
			dialog_title: this.title,
			allow_multiple: false,
			as_dataurl: true,
			restrictions: { allowed_file_types: ['.xlsx'] },
			on_success: (file) => {
				if (file && file.dataurl) this.check(file.dataurl);
			},
		});
	}

	check(dataurl) {
		frappe.dom.freeze(__('Checking the file...'));
		this.call(this.methods.check, { dataurl })
			.then((preview) => this.show_preview(preview, dataurl))
			.catch(() => {}) // Frappe has already shown the error
			.finally(() => frappe.dom.unfreeze());
	}

	show_preview(preview, dataurl) {
		const dialog = new frappe.ui.Dialog({
			title: this.title,
			size: 'extra-large',
			fields: [{ fieldname: 'preview', fieldtype: 'HTML', options: this.preview_html(preview) }],
		});
		if (preview.error_rows) {
			dialog.set_primary_action(__('Upload corrected file'), () => {
				dialog.hide();
				this.upload();
			});
		} else {
			dialog.set_primary_action(__('Save {0} rows', [preview.rows.length]), () => this.save(dialog, dataurl));
		}
		dialog.show();
	}

	save(dialog, dataurl) {
		dialog.disable_primary_action();
		frappe.dom.freeze(__('Saving...'));
		this.call(this.methods.save, { dataurl })
			.then((count) => {
				dialog.hide();
				frappe.show_alert({ message: __('{0} rows added', [count]), indicator: 'green' });
				this.on_saved();
			})
			.catch(() => dialog.enable_primary_action())
			.finally(() => frappe.dom.unfreeze());
	}

	preview_html({ columns, rows, note, error_rows }) {
		const esc = (value) => frappe.utils.escape_html(String(value || ''));
		const lines = (messages, tone) => messages.map((message) => `<div class="text-${tone}">${esc(message)}</div>`).join('');
		const summary = error_rows
			? `<p class="text-danger"><b>${__('{0} of {1} rows have an error. Nothing is saved until all rows are correct.', [error_rows, rows.length])}</b></p>`
			: `<p class="text-success"><b>${__('All {0} rows are correct. Check them once, then save.', [rows.length])}</b></p>`;
		// Columns that nobody filled only make the table wide.
		const used = columns.map((label, index) => index).filter((index) => rows.some((row) => row.cells[index]));
		const body = rows.map((row) => `
			<tr>
				<td>${row.number}</td>
				<td style="min-width: 220px">
					${lines(row.errors, 'danger')}${lines(row.warnings, 'warning')}
					${row.errors.length || row.warnings.length ? '' : `<span class="text-success">${__('OK')}</span>`}
				</td>
				${used.map((index) => `<td>${esc(row.cells[index])}</td>`).join('')}
			</tr>`).join('');
		return `
			${note ? `<p class="text-warning"><b>${esc(note)}</b></p>` : ''}
			${summary}
			<div style="max-height: 55vh; overflow: auto">
				<table class="table table-bordered small">
					<thead><tr>
						<th>${__('Excel row')}</th><th>${__('Result')}</th>
						${used.map((index) => `<th>${esc(columns[index])}</th>`).join('')}
					</tr></thead>
					<tbody>${body}</tbody>
				</table>
			</div>`;
	}
};
