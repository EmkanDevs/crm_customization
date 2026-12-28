// Copyright (c) 2026, Finbyz and contributors
// For license information, please see license.txt
//
// Windows used by the BD GBS and BD Tasks tabs, on top of the shared ones.

frappe.provide('crm_customization');

crm_customization.BD_TASK_API = 'crm_customization.crm_customization.bd.task_api.';
crm_customization.BD_PROJECT_API = 'crm_customization.crm_customization.bd.gbs_projects.';

crm_customization.BDTaskDialogs = class extends crm_customization.BDRegistrationDialogs {
	new_sub_task(stage) {
		this.open({
			title: __('New Sub-task'),
			fields: [
				{ fieldname: 'subject', label: __('Subject'), fieldtype: 'Data', reqd: 1 },
				crm_customization.bd_owner_field('assigned_to', __('Assign To')),
				{ fieldname: 'expected_completion_date', label: __('Expected Completion Date'), fieldtype: 'Date' },
			],
			api: crm_customization.BD_TASK_API,
			method: 'create_sub_task',
			args: (values) => ({ ...values, parent: stage.name }),
		});
	}

	link_project({ package: gbs, project_links }) {
		const linked = project_links.rows.map((row) => row.name);
		this.open({
			title: __('Link a Project to {0}', [frappe.utils.escape_html(gbs.gbs)]),
			fields: [{
				fieldname: 'project', label: __('Project'), fieldtype: 'Link', options: 'Project', reqd: 1,
				get_query: () => ({ filters: linked.length ? { name: ['not in', linked] } : {} }),
			}],
			api: crm_customization.BD_PROJECT_API,
			method: 'link_project',
			args: (values) => ({ ...values, gbs: gbs.name }),
		});
	}

	new_project({ package: gbs }) {
		const fixed = (fieldname, label, value) => ({ fieldname, label, fieldtype: 'Data', read_only: 1, default: value });
		this.open({
			title: __('New Project for {0}', [frappe.utils.escape_html(gbs.gbs)]),
			fields: [
				{ fieldname: 'project_name', label: __('Project Name'), fieldtype: 'Data', reqd: 1, default: `${gbs.client} · ${gbs.gbs}` },
				{ fieldname: 'expected_start_date', label: __('Expected Start Date'), fieldtype: 'Date' },
				{ fieldname: 'expected_end_date', label: __('Expected End Date'), fieldtype: 'Date' },
				{ fieldtype: 'Column Break' },
				fixed('subsidiary', __('Subsidiary Company'), gbs.subsidiary_company),
				fixed('client', __('Customer'), gbs.client),
				fixed('gbs_name', __('GBS'), gbs.gbs),
			],
			api: crm_customization.BD_PROJECT_API,
			method: 'create_project',
			args: ({ project_name, expected_start_date, expected_end_date }) => ({
				gbs: gbs.name, project_name, expected_start_date, expected_end_date,
			}),
		});
	}

	unlink_project(gbs, project) {
		frappe.confirm(__('Remove the link to {0}? The Project itself stays.', [frappe.utils.escape_html(project)]), () => {
			frappe.xcall(crm_customization.BD_PROJECT_API + 'unlink_project', { gbs, project }).then(() => this.on_saved());
		});
	}

	/** Without `row` this adds a new project. */
	edit_project(stage, row) {
		const awarded = "eval:doc.award_status=='Awarded'";
		const subcontract = "eval:doc.source=='Subcontract'";
		const dialog = this.open({
			title: row ? __('Project') : __('New Project'),
			fields: [
				{ fieldname: 'project_name', label: __('Project Name'), fieldtype: 'Data', reqd: 1 },
				{ fieldname: 'bid_submitted_on', label: __('Bid Submitted On'), fieldtype: 'Date' },
				{ fieldname: 'award_status', label: __('Award Status'), fieldtype: 'Select', options: ['Pending', 'Awarded', 'Lost', 'Not Submitted'], default: 'Pending' },
				{ fieldtype: 'Column Break' },
				{ fieldname: 'contract_value', label: __('Contract Value (SAR)'), fieldtype: 'Float', precision: 2, mandatory_depends_on: awarded },
				{ fieldname: 'source', label: __('Source'), fieldtype: 'Select', options: ['', 'Direct', 'Subcontract'], mandatory_depends_on: awarded },
				{ fieldname: 'main_contractor', label: __('Main Contractor'), fieldtype: 'Data', depends_on: subcontract, mandatory_depends_on: subcontract },
			],
			values: row,
			read_only: !stage.can_write,
			api: crm_customization.BD_TASK_API,
			method: 'save_project',
			args: (values) => ({ task: stage.name, modified: stage.modified, values, row: row ? row.name : '' }),
		});
		if (!row || !stage.can_write) return;
		dialog.set_secondary_action_label(__('Delete'));
		dialog.set_secondary_action(() => frappe.confirm(__('Delete this project?'), () => {
			frappe.xcall(crm_customization.BD_TASK_API + 'delete_project', {
				task: stage.name, modified: stage.modified, row: row.name,
			}).then(() => {
				dialog.hide();
				this.on_saved();
			});
		}));
	}
};
