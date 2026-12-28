// Copyright (c) 2026, Finbyz and contributors
// For license information, please see license.txt
//
// BD Tasks tab: every BD Task in one list, overdue first, and the full Task
// with its documents, follow-ups, projects and sub-tasks.

frappe.provide('crm_customization');

crm_customization.BDCCTasks = class extends crm_customization.BDCCStagePane {
	constructor(controller, $panel) {
		super(controller, $panel);
		// A manager follows the whole team, everyone else starts with their own work.
		this.filters = { mine: frappe.user.has_role('BD Manager') ? '' : '1', state: 'Open', stage: '' };
	}

	list_prefix() { return 'bdt'; }
	list_title() { return __('BD Tasks'); }
	list_search_hint() { return __('Search task, client, person...'); }
	list_doctype() { return 'Task'; }
	list_empty_message() { return __('No Tasks match these filters.'); }
	list_row_title(row) { return (row.parent_task ? '↳ ' : '') + crm_customization.BDTaskView.title(row); }
	list_row_badge(row) { return __(this.list_row_status(row)); }
	list_row_status(row) { return row.overdue ? 'Overdue' : row.shown_status; }
	/** Without a stage number, the Task ID tells two equal rows apart. */
	list_row_meta(row) { return [row.attempt ? '' : row.name, row.client, row.assignee_name, row.exp_end_date]; }
	list_match(row) { return [row.name, this.list_row_title(row), row.client, row.assignee_name].filter(Boolean).join(' '); }

	page_method() { return crm_customization.BD_TASK_API + 'get_task_page'; }

	mount_list_pane() {
		this.$panel.find('.sc-list-tools').after(crm_customization.BDTaskView.filters_html(this.filters));
		this.$panel.on('change', '.bdt-filters select', (e) => {
			this.filters[e.target.dataset.filter] = e.target.value;
			this.load_list();
		});
		super.mount_list_pane();
	}

	/** The order (overdue first) and sub-tasks need a server method of their own. */
	load_list() {
		return this.fetch_list(crm_customization.BD_TASK_API + 'get_task_list', {
			mine: this.filters.mine ? 1 : 0,
			state: this.filters.state,
			stage: this.filters.stage,
		});
	}

	actions() {
		return {
			'add-follow-up': () => this.when_clean(() => this.dialogs.add_follow_up(
				[{ value: this.data.task.name, label: crm_customization.BDTaskView.title(this.data.task) }]
			)),
			'add-sub-task': () => this.when_clean(() => this.dialogs.new_sub_task(this.data.task)),
			'edit-project': ($el) => this.when_clean(() => this.dialogs.edit_project(
				this.data.task, this.data.projects.find((row) => row.name === $el.data('row'))
			)),
			'show-task': ($el) => this.when_clean(() => this.open_record($el.data('task'))),
		};
	}

	new_form() {
		const [stage, owner, expected, ...stage_details] = crm_customization.bd_new_stage_fields('doc.gbs && !doc.gbs_category');
		return {
			title: __('New stage Task'),
			note: __('A new client starts in the BD Registration tab.'),
			method: crm_customization.BD_API + 'create_stage',
			args: ({ gbs_category, ...values }) => values,
			fields: [
				{
					fieldname: 'gbs', label: __('GBS'), fieldtype: 'Link', options: 'BD GBS', reqd: 1,
					get_query: () => ({ filters: this.context_filters() }),
					onchange: () => this.load_gbs_details(),
				},
				{ fieldname: 'gbs_category', label: __('GBS Category'), fieldtype: 'Data', read_only: 1, depends_on: 'gbs_category' },
				stage,
				{ fieldtype: 'Column Break' },
				owner,
				expected,
				{ fieldtype: 'Column Break' },
				...stage_details,
			],
			values: { stage: 'Prequalification' },
		};
	}

	/** Only a package without a category asks for one. Its contact is the suggested owner. */
	load_gbs_details() {
		const form = this.form;
		const gbs = form.get_value('gbs');
		if (!gbs) return form.set_value('gbs_category', '');
		return frappe.db.get_value('BD GBS', gbs, ['category', 'assigned_to']).then(({ message }) => {
			if (form.get_value('gbs') !== gbs) return;
			const { category, assigned_to } = message || {};
			form.set_value('gbs_category', category || '');
			if (!form.get_value('owner')) form.set_value('owner', crm_customization.bd_listed_owner(assigned_to));
		});
	}

	save() {
		const values = this.form.get_values();
		if (!values) return;
		const { name, modified, parent_task } = this.data.task;
		if (parent_task) {
			this.save_form(frappe.xcall(crm_customization.BD_TASK_API + 'save_sub_task', {
				name, modified, status: values.status, exp_end_date: values.exp_end_date || '',
			}));
			return;
		}
		this.save_form(frappe.xcall(crm_customization.BD_API + 'save_stage', {
			name,
			modified,
			values: crm_customization.bd_pick_values(this.stage_fields, values),
			checks: this.dialogs.ticked('checks', this.data.task, values),
			steps: this.dialogs.ticked('steps', this.data.task, values),
			files: crm_customization.BDDocumentFiles.picked(this.data.task, values),
		}));
	}

	render_page() {
		const task = this.data.task;
		this.$body.html(new crm_customization.BDTaskView(this.data).html());
		this.$panel.find('[data-action="save"]').toggle(Boolean(task.can_write));

		this.stage_fields = task.parent_task ? this.sub_task_fields() : crm_customization.bd_stage_fields(task);
		if (!task.can_write) this.stage_fields.forEach((df) => { df.read_only = 1; });
		this.make_form(task.parent_task ? this.stage_fields : [
			...this.stage_fields,
			...this.dialogs.tick_fields('checks', __('Required documents'), task),
			...this.dialogs.tick_fields('steps', __('Steps'), task),
		]);
		new crm_customization.BDDocumentFiles(this.form, task);
	}

	sub_task_fields() {
		const statuses = ['Open', 'Working', 'Pending Review', 'Completed', 'Cancelled'];
		return [
			{ fieldname: 'status', label: __('Status'), fieldtype: 'Select', reqd: 1, options: statuses },
			{ fieldtype: 'Column Break' },
			{ fieldname: 'exp_end_date', label: __('Expected Completion Date'), fieldtype: 'Date' },
		];
	}

	saved_values() {
		const task = this.data.task;
		const values = { ...task };
		['checks', 'steps'].forEach((kind) => (task[kind] || []).forEach((row) => {
			values[`${kind}_${row.name}`] = row.completed ? 1 : 0;
		}));
		(task.checks || []).forEach((row) => {
			values[crm_customization.BDDocumentFiles.fieldname(row)] = row.file_url || '';
		});
		return values;
	}
};
