// Copyright (c) 2026, Finbyz and contributors
// For license information, please see license.txt
//
// BD Registration tab: one page per Subsidiary and Client. The registration,
// its GBS stages and the follow-ups are all read from the BD Tasks.

frappe.provide('crm_customization');

crm_customization.BDCCRegistration = class extends crm_customization.BDCCStagePane {
	list_prefix() { return 'bdr'; }
	list_title() { return __('Registrations'); }
	list_search_hint() { return __('Search client, subsidiary, REG...'); }
	list_doctype() { return 'BD Registration'; }
	list_fields() { return ['name', 'client', 'subsidiary_company', 'reg_status', 'vendor_no']; }
	list_order_by() { return 'subsidiary_company asc, client asc'; }
	list_empty_message() { return __('No registrations yet.'); }
	list_row_title(row) { return row.client; }
	list_row_badge(row) { return row.reg_status; }
	list_row_status(row) { return row.reg_status; }
	list_row_meta(row) { return [row.subsidiary_company, row.name]; }
	list_match(row) { return [row.name, row.client, row.subsidiary_company, row.vendor_no].filter(Boolean).join(' '); }

	page_method() { return crm_customization.BD_API + 'get_registration_page'; }

	actions() {
		return {
			'add-package': () => this.when_clean(() => this.dialogs.new_package(this._saved_doc)),
			'add-stage': ($el) => this.when_clean(() => this.dialogs.new_stage(
				this.data.packages.find((row) => row.name === $el.data('package'))
			)),
			'add-follow-up': () => this.when_clean(() => this.dialogs.add_follow_up(
				this.view().stage_options(), this.follow_up_stage()
			)),
			'stages-template': ($el) => this.stage_excel($el.data('package')).download(),
			'stages-upload': ($el) => this.when_clean(() => this.stage_excel($el.data('package')).upload()),
			'follow-ups-template': () => this.follow_up_excel().download(),
			'follow-ups-upload': () => this.when_clean(() => this.follow_up_excel().upload()),
			'filter-follow-ups': ($el) => {
				this._follow_up_filter = { page: this._saved_doc, task: $el.data('task') || '' };
				this.$body.find('.bdr-follow-ups').replaceWith(this.view().follow_ups_html());
			},
		};
	}

	stage_excel(name) {
		const package_row = this.data.packages.find((row) => row.name === name);
		return new crm_customization.BDExcelUpload({
			title: __('Upload stages to GBS {0}', [frappe.utils.escape_html(package_row.gbs)]),
			methods: { template: 'get_stage_template', check: 'check_stages', save: 'import_stages' },
			args: { gbs: name },
			on_saved: () => this.after_save(this._saved_doc),
		});
	}

	follow_up_excel() {
		return new crm_customization.BDExcelUpload({
			title: __('Upload follow-ups of {0}', [frappe.utils.escape_html(this.data.registration.client)]),
			methods: { template: 'get_follow_up_template', check: 'check_follow_ups', save: 'import_follow_ups' },
			args: { registration: this._saved_doc },
			on_saved: () => this.after_save(this._saved_doc),
		});
	}

	new_form() {
		return {
			title: __('New BD Registration'),
			note: __('Saving creates the Registration Task with its checklist and assigns it.'),
			method: crm_customization.BD_API + 'create_registration',
			fields: [
				{ fieldname: 'subsidiary_company', label: __('Subsidiary Company'), fieldtype: 'Link', options: 'Subsidairy Company', reqd: 1 },
				{ fieldname: 'client', label: __('Client'), fieldtype: 'Link', options: 'Customer', reqd: 1 },
				{ fieldname: 'bd_task_reference', label: __('BD Task Reference'), fieldtype: 'Link', options: 'Business Request' },
				{ fieldtype: 'Column Break' },
				crm_customization.bd_owner_field('assigned_to', __('Assigned To')),
				{ fieldname: 'vendor_no', label: __('Vendor No'), fieldtype: 'Data' },
				{ fieldtype: 'Column Break' },
				{ fieldname: 'date_received', label: __('Date Received'), fieldtype: 'Date', reqd: 1 },
				{ fieldname: 'expected_completion_date', label: __('Expected Completion Date'), fieldtype: 'Date' },
			],
			values: {
				subsidiary_company: this._current_subsidiary,
				client: this._current_customer,
				bd_task_reference: this._current_business_request,
				date_received: frappe.datetime.get_today(),
			},
		};
	}

	save() {
		const values = this.form.get_values();
		if (!values) return;
		this.save_form(frappe.xcall(crm_customization.BD_API + 'save_registration', {
			name: this._saved_doc,
			modified: this.data.registration_task.modified,
			values: crm_customization.bd_pick_values(this.form_fields, values),
			vendor_no: values.vendor_no || '',
		}));
	}

	/** The follow-up filter belongs to the page it was picked on. */
	follow_up_stage() {
		const filter = this._follow_up_filter;
		return filter && filter.page === this._saved_doc ? filter.task : '';
	}

	view() { return new crm_customization.BDRegistrationView(this.data, this.follow_up_stage()); }

	render_page() {
		this.$body.html(this.view().html());
		const is_mine = Boolean(this.data.registration_task);
		this.$panel.find('[data-action="save"]').toggle(is_mine);
		if (!is_mine) return this.make_form(this.copied_fields());
		const fields = crm_customization.bd_stage_fields(this.data.registration_task);
		fields.splice(1, 0, { fieldname: 'vendor_no', label: __('Vendor No'), fieldtype: 'Data' });
		this.make_form(fields);
	}

	/** In phase 2 the Task of another person is hidden, so show what the registration copied. */
	copied_fields() {
		const fixed = (fieldname, label, fieldtype = 'Data') => ({ fieldname, label, fieldtype, read_only: 1 });
		return [
			fixed('owner_name', __('Assigned To')),
			{ fieldtype: 'Column Break' },
			fixed('vendor_no', __('Vendor No')),
			{ fieldtype: 'Column Break' },
			fixed('reg_expires_on', __('Expires On'), 'Date'),
		];
	}

	saved_values() {
		if (!this.data.registration_task) return { ...this.data.registration, owner_name: this.data.owner_name };
		return { ...this.data.registration_task, vendor_no: this.data.registration.vendor_no };
	}
};
