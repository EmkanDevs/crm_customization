// Copyright (c) 2026, Finbyz and contributors
// For license information, please see license.txt
//
// Markup of the BD Tasks tab, built from the server's page data.

frappe.provide('crm_customization');

crm_customization.BDTaskView = class extends crm_customization.BDRegistrationView {
	html() {
		const { task } = this.data;
		if (task.parent_task) return this.header_html(this.sub_task_facts());
		return this.header_html(this.stage_facts())
			+ (task.bd_stage === 'RFQ Invitation' ? this.projects_html() : '')
			+ this.sub_tasks_html()
			+ this.task_follow_ups_html();
	}

	header_html(facts) {
		const { task, registration, package: gbs } = this.data;
		return `
			<div class="sc-form-section">
				<div class="sc-form-section-header">
					<h2>${this.esc(this.constructor.title(task))}</h2>
					<span class="text-muted small">${this.esc(task.name)}</span>
					${this.status_pill({ bd_status: task.bd_status || task.status, overdue: task.overdue })}
				</div>
				<div class="bdr-row">
					${this.record_link('bd_registration', registration.name, `${registration.client} · ${registration.subsidiary_company}`)}
					${gbs ? this.record_link('bd_gbs', gbs.name, gbs.gbs) : ''}
					${facts}
				</div>
				<div class="bdr-form"></div>
			</div>
		`;
	}

	stage_facts() {
		const { checks } = this.data.task;
		const done = checks.filter((row) => row.completed).length;
		return `
			<span class="bdr-pill">${this.esc(__(this.data.task.bd_stage))}</span>
			<span class="bdr-pill">${__('Documents')} ${done}/${checks.length}</span>`;
	}

	sub_task_facts() {
		const { task } = this.data;
		return `
			<button class="bdr-chip" data-action="show-task" data-task="${this.esc(task.parent_task)}">
				${__('Part of')}: ${this.esc(task.parent_subject)}
			</button>
			<span class="text-muted small">${__('Assigned to')} ${this.esc(task.assignee_name)} · ${__('Stage owner')} ${this.esc(task.owner_name)}</span>`;
	}

	sub_tasks_html() {
		const rows = this.data.sub_tasks.map((row) => `
			<tr class="bdr-click" data-action="show-task" data-task="${this.esc(row.name)}">
				<td>${this.esc(row.name)}</td>
				<td>${this.esc(row.subject)}</td>
				<td>${this.esc(row.assignee_name)}</td>
				<td>${this.status_pill({ bd_status: row.shown_status, overdue: row.overdue })}</td>
				<td>${this.date(row.exp_end_date)}</td>
			</tr>`);
		return this.section_html({
			title: __('Sub-tasks'),
			note: __('Work given to another person. The stage cannot close while one is open.'),
			action: 'add-sub-task',
			heads: [__('Task'), __('Subject'), __('Assigned To'), __('Status'), __('Expected')],
			rows,
		});
	}

	projects_html() {
		const rows = this.data.projects.map((row) => `
			<tr class="bdr-click" data-action="edit-project" data-row="${this.esc(row.name)}">
				<td>${this.esc(row.project_name)}</td>
				<td>${this.date(row.bid_submitted_on)}</td>
				<td>${this.esc(__(row.award_status))}</td>
				<td>${row.contract_value ? this.esc(format_number(row.contract_value, null, 2)) : '—'}</td>
				<td>${this.esc(row.source)}</td>
				<td>${this.esc(row.main_contractor)}</td>
			</tr>`);
		return this.section_html({
			title: __('Projects'),
			action: 'edit-project',
			heads: [__('Project Name'), __('Bid Submitted On'), __('Award Status'), __('Contract Value (SAR)'), __('Source'), __('Main Contractor')],
			rows,
		});
	}

	task_follow_ups_html() {
		const rows = this.data.follow_ups.map((row) => `
			<tr>
				<td>${this.date(row.follow_up_date)}</td>
				<td>${this.esc([row.party, row.department].filter(Boolean).join(' · '))}</td>
				<td>${this.esc(row.follow_up_type)}</td>
				<td>${this.esc(row.feedback)}</td>
				<td>${this.esc(row.added_by_name)}</td>
			</tr>`);
		return this.section_html({
			title: __('Follow-ups'),
			action: 'add-follow-up',
			heads: [__('Date'), __('Party'), __('Type'), __('Feedback'), __('By')],
			rows,
		});
	}

	section_html({ title, note, action, heads, rows }) {
		const add = this.data.task.can_write
			? `<div class="bdr-add-bar"><button class="sc-add-row-btn" data-action="${action}">+ ${__('Add row')}</button></div>` : '';
		return `
			<div class="sc-form-section">
				<div class="sc-form-section-header"><h2>${title}</h2></div>
				${note ? `<p class="text-muted small">${note}</p>` : ''}
				<div class="sc-table-wrap"><table class="sc-child-table">
					<thead><tr>${heads.map((head) => `<th>${head}</th>`).join('')}</tr></thead>
					<tbody>${rows.join('') || `<tr class="sc-no-data-row"><td colspan="${heads.length}">${__('None yet')}</td></tr>`}</tbody>
				</table></div>
				${add}
			</div>
		`;
	}

	/** The number is the one shown in the GBS, for example "#2 Prequalification · Civil". */
	static title(task) {
		return task.attempt ? `#${task.attempt} ${task.subject}` : task.subject;
	}

	static filters_html(filters) {
		const select = (key, options) => `
			<select data-filter="${key}">${options.map(([value, label]) => `
				<option value="${value}" ${filters[key] === value ? 'selected' : ''}>${label}</option>`).join('')}
			</select>`;
		return `
			<div class="bdt-filters">
				${select('mine', [['1', __('My Tasks')], ['', __('All Tasks')]])}
				${select('state', [['Open', __('Open')], ['Overdue', __('Overdue')], ['Closed', __('Closed')], ['', __('Any status')]])}
				${select('stage', [['', __('Any stage')], ...['Registration', 'Prequalification', 'PQ Project', 'RFQ Invitation', 'Sub-task']
					.map((stage) => [stage, __(stage)])])}
			</div>
		`;
	}
};
