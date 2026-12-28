// Copyright (c) 2026, Finbyz and contributors
// For license information, please see license.txt
//
// Shared definition of a BD Task (one "Subsidairy Company Task Register" row).
// Used by the BD Control Center (Task Registered dialog) and the BD Task
// Center page, so both show the same fields in the same layout. Add a new
// task field here and both pages pick it up.

frappe.provide('crm_customization');

// Progress shown for each Stage. Keep in step with STAGE_PROGRESS in
// page/bd_task_center/bd_task_center.py.
crm_customization.BD_TASK_STAGES = ['Registration', 'Prequalification', 'PQ Project', 'RFQ Invitation'];
crm_customization.BD_TASK_STAGE_PROGRESS = {
	'Registration': 25,
	'Prequalification': 50,
	'PQ Project': 75,
	'RFQ Invitation': 100,
};

crm_customization.bd_task_progress = function (stage) {
	return crm_customization.BD_TASK_STAGE_PROGRESS[stage] || 0;
};

crm_customization.BD_TASK_STATUSES = [
	'Not Started', 'Not Qualified', 'Pending Approval', 'Waiting for the Request Approval',
	'Pending Submission', 'Pending Re-Submission', 'In Process', 'On Hold', 'Qualified',
	'Completed', 'Rejected', 'Under Qualification', 'Cancelled',
];

// Statuses that end a task, so it can no longer be overdue.
crm_customization.BD_TASK_CLOSED_STATUSES = ['Completed', 'Qualified', 'Not Qualified', 'Rejected', 'Cancelled'];

crm_customization.BD_TASK_FOLLOW_UP_TYPES = ['Email', 'Phone', 'Meeting', 'Face to Face', 'LinkedIn', 'WhatsApp', 'Other'];

/**
 * Field definitions for a BD Task, in frappe.ui.Dialog / FieldGroup format.
 */
crm_customization.bd_task_field_dfs = function (read_only) {
	const sel = (opts) => ['', ...opts].join('\n');
	const dfs = [
		{ fieldname: 'client', label: __('Client'), fieldtype: 'Link', options: 'Customer' },
		{ fieldname: 'bd_task', label: __('BD Task'), fieldtype: 'Data' },
		{ fieldtype: 'Column Break' },
		{ fieldname: 'category', label: __('Category'), fieldtype: 'Link', options: 'BD Request Category' },
		{ fieldname: 'vendor_no', label: __('Vendor No'), fieldtype: 'Data' },
		{ fieldtype: 'Section Break' },
		{ fieldname: 'status', label: __('Status'), fieldtype: 'Select', options: sel(crm_customization.BD_TASK_STATUSES) },
		{ fieldname: 'reason', label: __('Reason'), fieldtype: 'Data' },
		{ fieldname: 'expires_on', label: __('Expires On'), fieldtype: 'Date' },
		{ fieldtype: 'Column Break' },
		{ fieldname: 'stage', label: __('Stage'), fieldtype: 'Select', options: sel(crm_customization.BD_TASK_STAGES) },
		{ fieldname: 'service_in_sap', label: __('Service in SAP'), fieldtype: 'Data' },
		{ fieldtype: 'Section Break' },
		{ fieldname: 'gbs', label: __('Category Name'), fieldtype: 'Data' },
		{ fieldtype: 'Column Break' },
		{ fieldname: 'p_q', label: __('PQ'), fieldtype: 'Select', options: sel(['Yes', 'No']) },
		{ fieldname: 'pq_project', label: __('PQ Project'), fieldtype: 'Select', options: sel(['Yes', 'No']) },
		{ fieldtype: 'Section Break' },
		{ fieldname: 'project_name', label: __('Project Name'), fieldtype: 'Link', options: 'Project' },
		{ fieldname: 'registration_status', label: __('Registration Status'), fieldtype: 'Select', options: sel(['Pending', 'In Process', 'Pending Approval', 'Registered']) },
		{ fieldtype: 'Column Break' },
		{ fieldname: 'reg', label: __('Registration'), fieldtype: 'Select', options: sel(['In Process', 'Pending', 'Pending Approval', 'Projects Only', 'Yes']) },
		{ fieldtype: 'Section Break', label: __('Request Details') },
		{ fieldname: 'serial_number', label: __('Serial Number'), fieldtype: 'Data', read_only: 1, description: __('Auto-generated on save, e.g. BD-Task-00001.') },
		{ fieldname: 'bd_task_reference', label: __('BD Task Reference'), fieldtype: 'Link', options: 'Business Request' },
		{ fieldname: 'request_raised_date', label: __('Request Raised Date'), fieldtype: 'Date', description: __('Fetched from the BD Task Reference. Enter manually if no reference is selected.') },
		{ fieldname: 'date_received', label: __('Date Received'), fieldtype: 'Date' },
		{ fieldtype: 'Column Break' },
		{ fieldname: 'assigned_to', label: __('Assigned To'), fieldtype: 'Link', options: 'User' },
		{ fieldname: 'expected_completion_date', label: __('Expected Completion Date'), fieldtype: 'Date' },
		{ fieldname: 'submission_date', label: __('Submission Date'), fieldtype: 'Date' },
		{ fieldtype: 'Section Break', label: __('Follow-up') },
		{
			fieldname: 'follow_ups', label: __('Follow-ups'), fieldtype: 'Table',
			cannot_add_rows: 0, in_place_edit: 1, data: [],
			fields: [
				{ fieldname: 'type_of_follow_up', label: __('Type of Follow-up'), fieldtype: 'Select', in_list_view: 1, columns: 3, options: sel(crm_customization.BD_TASK_FOLLOW_UP_TYPES) },
				{ fieldname: 'feedback', label: __('Feedback'), fieldtype: 'Data', in_list_view: 1, columns: 4 },
				{ fieldname: 'follow_up_date', label: __('Date'), fieldtype: 'Date', in_list_view: 1, columns: 3 },
			],
		},
	];
	if (read_only) {
		dfs.forEach((df) => {
			if (!df.fieldname) return;
			df.read_only = 1;
			if (df.fieldtype === 'Table') Object.assign(df, { cannot_add_rows: 1, cannot_delete_rows: 1, in_place_edit: 0 });
		});
	}
	return dfs;
};

/**
 * Fill Request Raised Date from the chosen Business Request (its Request
 * Date, else its creation date). `set(date)` writes it to the form, and
 * `still_current()` (optional) returns false if the reference changed
 * while the request was in flight.
 */
crm_customization.bd_task_fetch_request_date = function (ref, set, still_current) {
	if (!ref) return;
	frappe.db.get_value('Business Request', ref, ['request_date', 'creation']).then((r) => {
		const br = (r && r.message) || {};
		const date = br.request_date || (br.creation ? br.creation.split(' ')[0] : null);
		if (date && (!still_current || still_current())) set(date);
	});
};

// Follow-ups are stored on the task row as a JSON string; the Table field
// works with an array of {type_of_follow_up, feedback, follow_up_date}.
crm_customization.bd_task_follow_ups_parse = function (v) {
	if (Array.isArray(v)) return v;
	try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
};

crm_customization.bd_task_follow_ups_dump = function (rows) {
	const clean = (rows || [])
		.map((r) => ({
			type_of_follow_up: r.type_of_follow_up || '',
			feedback: r.feedback || '',
			follow_up_date: r.follow_up_date || '',
		}))
		.filter((r) => r.type_of_follow_up || r.feedback || r.follow_up_date);
	return clean.length ? JSON.stringify(clean) : '';
};

// A Table control in a dialog or FieldGroup ignores set_value, so load the
// follow-ups by giving the grid its data and redrawing it.
crm_customization.bd_task_set_follow_ups = function (ctrl, value) {
	if (!ctrl) return;
	const rows = crm_customization.bd_task_follow_ups_parse(value).map((r, i) => (
		Object.assign({}, r, { idx: i + 1, name: 'fu-' + (i + 1) })
	));
	ctrl.df.data = rows;
	if (ctrl.grid) ctrl.grid.df.data = rows;
	ctrl.refresh();
};
