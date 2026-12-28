// Copyright (c) 2026, Finbyz and contributors
// For license information, please see license.txt
//
// Small windows used by the BD tabs. Each one calls the server and
// then runs `on_saved`, so the tab can reload from the saved Tasks.

frappe.provide('crm_customization');

crm_customization.BD_API = 'crm_customization.crm_customization.bd.api.';

crm_customization.BDRegistrationDialogs = class {
	constructor(on_saved, open_full_form) {
		this.on_saved = on_saved;
		this.open_full_form = open_full_form;
	}

	new_package(registration) {
		this.open({
			title: __('New GBS'),
			fields: [
				{ fieldname: 'gbs', label: __('GBS Name'), fieldtype: 'Data', reqd: 1 },
				crm_customization.bd_package_owner_field(),
			],
			method: 'create_package',
			args: (values) => ({ ...values, registration }),
		});
	}

	new_stage(package_row) {
		this.open({
			title: __('New stage for {0}', [frappe.utils.escape_html(package_row.gbs)]),
			fields: crm_customization.bd_new_stage_fields(package_row.category ? 'false' : 'true'),
			values: { stage: 'Prequalification', owner: crm_customization.bd_listed_owner(package_row.assigned_to) },
			method: 'create_stage',
			args: (values) => ({ ...values, gbs: package_row.name }),
		});
	}

	add_follow_up(stages, selected) {
		this.open({
			title: __('New Follow-up'),
			fields: [
				{ fieldname: 'task', label: __('Stage'), fieldtype: 'Select', reqd: 1, options: stages, default: selected || stages[0].value },
				{ fieldname: 'follow_up_date', label: __('Date'), fieldtype: 'Date', default: 'Today' },
				{ fieldname: 'party', label: __('Party'), fieldtype: 'Select', reqd: 1, options: ['External', 'Internal'], default: 'External' },
				{ fieldname: 'department', label: __('Department'), fieldtype: 'Link', options: 'Department', depends_on: "eval:doc.party=='Internal'", mandatory_depends_on: "eval:doc.party=='Internal'" },
				{ fieldname: 'follow_up_type', label: __('Type'), fieldtype: 'Select', options: ['Email', 'Phone', 'WhatsApp', 'LinkedIn', 'Meeting', 'Visit', 'Portal'], default: 'Email' },
				{ fieldname: 'feedback', label: __('Feedback'), fieldtype: 'Small Text', reqd: 1 },
			],
			method: 'add_follow_up',
			args: (values) => values,
		});
	}

	/** Quick window for one stage Task, with its documents and steps. */
	edit_stage(name) {
		Promise.all([
			frappe.xcall(crm_customization.BD_API + 'get_stage', { name }),
			crm_customization.load_bd_owners(),
		]).then(([stage]) => {
			const fields = crm_customization.bd_stage_fields(stage);
			if (!stage.can_write) fields.forEach((df) => { df.read_only = 1; });
			const dialog = this.open({
				title: `${frappe.utils.escape_html(stage.subject)} · ${stage.name}`,
				size: 'large',
				fields: [
					...fields,
					...this.tick_fields('checks', __('Required documents'), stage),
					...this.tick_fields('steps', __('Steps'), stage),
				],
				values: stage,
				read_only: !stage.can_write,
				method: 'save_stage',
				args: (values) => ({
					name: stage.name,
					modified: stage.modified,
					values: crm_customization.bd_pick_values(fields, values),
					checks: this.ticked('checks', stage, values),
					steps: this.ticked('steps', stage, values),
					files: crm_customization.BDDocumentFiles.picked(stage, values),
				}),
			});
			dialog.$wrapper.addClass('bdr-field-grid');
			new crm_customization.BDDocumentFiles(dialog, stage);
			dialog.set_secondary_action_label(__('Edit Full Form'));
			dialog.set_secondary_action(() => {
				dialog.hide();
				this.open_full_form(stage.name);
			});
		});
	}

	tick_fields(kind, label, stage) {
		if (!stage[kind].length) return [];
		return [
			{ fieldtype: kind === 'checks' ? 'Section Break' : 'Column Break', label },
			...stage[kind].flatMap((row) => [
				{
					fieldname: `${kind}_${row.name}`,
					label: frappe.utils.escape_html(row.label),
					fieldtype: 'Check',
					default: row.completed ? 1 : 0,
					read_only: stage.can_write ? 0 : 1,
				},
				...(kind === 'checks' ? [crm_customization.BDDocumentFiles.field(row)] : []),
			]),
		];
	}

	ticked(kind, stage, values) {
		return stage[kind].filter((row) => values[`${kind}_${row.name}`]).map((row) => row.name);
	}

	open({ title, size, fields, values, read_only, method, args, api = crm_customization.BD_API }) {
		const dialog = new frappe.ui.Dialog({ title, size, fields });
		if (!read_only) {
			dialog.set_primary_action(__('Save'), (form_values) => {
				dialog.disable_primary_action();
				frappe.xcall(api + method, args(form_values))
					.then(() => {
						dialog.hide();
						frappe.show_alert({ message: __('Saved'), indicator: 'green' });
						this.on_saved();
					})
					.catch(() => dialog.enable_primary_action());
			});
		}
		dialog.show();
		if (values) dialog.set_values(values);
		return dialog;
	}
};

/** Load the owner list once. Call before building any form with an owner field. */
crm_customization.load_bd_owners = function () {
	if (crm_customization.bd_owners) return Promise.resolve();
	return frappe.xcall(crm_customization.BD_API + 'get_owners').then((owners) => {
		crm_customization.bd_owners = owners;
	});
};

/** A saved owner who has since left stays in the list, so the form can show them. */
crm_customization.bd_owner_field = function (fieldname, label, current, current_name) {
	const owners = crm_customization.bd_owners;
	const is_listed = !current || owners.some((owner) => owner.value === current);
	const extra = is_listed ? [] : [{ value: current, label: current_name || current }];
	return { fieldname, label, fieldtype: 'Select', reqd: 1, options: [{ value: '', label: '' }, ...extra, ...owners] };
};

/** Contact of a package. Optional, and never copied to stages that already exist. */
crm_customization.bd_package_owner_field = function (current, current_name) {
	return { ...crm_customization.bd_owner_field('assigned_to', __('Assigned To'), current, current_name), reqd: 0 };
};

/** Someone who has left cannot own a new stage. */
crm_customization.bd_listed_owner = function (user) {
	return crm_customization.bd_owners.some((owner) => owner.value === user) ? user : '';
};

/** Fields that start a stage. `needs_category` is a JS condition on the form's `doc`. */
crm_customization.bd_new_stage_fields = function (needs_category) {
	const stage_is = (stage) => `eval:doc.stage=='${stage}'`;
	const first_prequalification = `${stage_is('Prequalification')} && ${needs_category}`;
	return [
		{ fieldname: 'stage', label: __('Stage'), fieldtype: 'Select', reqd: 1, options: ['Prequalification', 'PQ Project', 'RFQ Invitation'] },
		crm_customization.bd_owner_field('owner', __('Assigned To')),
		{ fieldname: 'expected_completion_date', label: __('Expected Completion Date'), fieldtype: 'Date' },
		{
			fieldname: 'category', label: __('Category'), fieldtype: 'Link', options: 'BD Request Category',
			depends_on: first_prequalification,
			mandatory_depends_on: first_prequalification,
			description: __('Copied to the GBS and then locked.'),
		},
		{ fieldname: 'rfq_no', label: __('RFQ No'), fieldtype: 'Data', depends_on: stage_is('RFQ Invitation') },
		{ fieldname: 'rfq_received_on', label: __('RFQ Received On'), fieldtype: 'Date', depends_on: stage_is('RFQ Invitation') },
	];
};

/**
 * Work fields of a stage, shared by the registration panel, the BD Tasks tab
 * and the quick window. The client set this order; `.bdr-field-grid` lays the
 * fields out in rows, so they need no column breaks.
 */
crm_customization.bd_stage_fields = function ({ bd_stage: stage, bd_owner, owner_name }) {
	const is_rfq = stage === 'RFQ Invitation';
	const is_registration = stage === 'Registration';
	const needs_reason = "eval:['On Hold','Not Qualified','Rejected','Cancelled'].includes(doc.bd_status)";
	const date = (fieldname, label) => ({ fieldname, label, fieldtype: 'Date' });
	return [
		{
			fieldname: 'bd_status', label: is_registration ? __('Registration Status') : __('Status'),
			fieldtype: 'Select', reqd: 1, options: crm_customization.BD_TASK_STATUSES,
		},
		crm_customization.bd_owner_field('bd_owner', __('Assigned To'), bd_owner, owner_name),
		...(is_registration ? [date('bd_request_raised_date', __('Request Raised Date'))] : []),
		date('exp_start_date', __('Date Received')),
		date('bd_submission_date', __('Submission Date')),
		date('exp_end_date', __('Expected Completion Date')),
		date('bd_completed_on', __('Completed On')),
		...(is_rfq ? [] : [date('bd_expires_on', __('Expires On'))]),
		{ fieldname: 'bd_reason', label: __('Reason'), fieldtype: 'Link', options: 'Delay Reason', mandatory_depends_on: needs_reason },
		...(stage === 'PQ Project' ? [{ fieldname: 'bd_project', label: __('Project'), fieldtype: 'Link', options: 'Project' }] : []),
		...(is_rfq ? [
			{ fieldname: 'bd_rfq_no', label: __('RFQ No'), fieldtype: 'Data' },
			date('bd_rfq_received_on', __('RFQ Received On')),
		] : []),
		{ fieldname: 'bd_remarks', label: __('Remarks'), fieldtype: 'Small Text' },
	];
};

/** Cleared fields are missing from form values, so send them as empty. */
crm_customization.bd_pick_values = function (fields, values) {
	const picked = {};
	fields.forEach((df) => {
		if (df.fieldname && df.fieldname !== 'vendor_no') picked[df.fieldname] = values[df.fieldname] || '';
	});
	return picked;
};
