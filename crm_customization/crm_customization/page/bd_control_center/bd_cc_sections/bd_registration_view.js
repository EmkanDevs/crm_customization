// Copyright (c) 2026, Finbyz and contributors
// For license information, please see license.txt
//
// Markup of the BD Registration tab, built from the server's page data.

frappe.provide('crm_customization');

/** The color class of a status, for BD statuses and for ERPNext's own on sub-tasks. */
crm_customization.bd_status_tone = function (status) {
	const tones = {
		good: ['Completed', 'Qualified'],
		bad: ['Not Qualified', 'Rejected', 'Cancelled', 'Overdue'],
		wait: ['On Hold', 'Pending Submission', 'Pending Re-Submission', 'Pending Approval', 'Waiting for the Request Approval', 'Pending Review'],
		idle: ['Not Started', 'Open'],
	};
	return Object.keys(tones).find((tone) => tones[tone].includes(status)) || 'active';
};

crm_customization.BDRegistrationView = class {
	constructor(data, follow_up_stage) {
		this.data = data;
		this.follow_up_stage = follow_up_stage;
		this.esc = (value) => frappe.utils.escape_html(String(value === 0 ? 0 : value || ''));
	}

	html() {
		return this.registration_html() + this.packages_html() + this.follow_ups_html();
	}

	registration_html() {
		const { registration, registration_task: task } = this.data;
		const all_done = task && task.checks_done === task.checks_total;
		const documents = task && `
			<div class="bdr-row bdr-documents">
				<span class="bdr-pill ${all_done ? 'good' : 'wait'}">${__('Documents')} ${task.checks_done}/${task.checks_total}</span>
				<button class="sc-add-row-btn" data-action="open-task" data-task="${this.esc(task.name)}">${__('Checklist')}</button>
				<button class="sc-add-row-btn" data-action="open-record" data-tab="bd_tasks" data-name="${this.esc(task.name)}">${__('Open Task')} ↗</button>
			</div>`;
		return `
			<div class="bdr-page-head">
				<div class="bdr-grow">
					<div class="bdr-note">${__('BD Registration')} · ${this.esc(registration.name)}${task ? ` · ${__('Task')} ${this.esc(task.name)}` : ''}</div>
					<h2>${this.esc(registration.client)} · ${this.esc(registration.subsidiary_company)}</h2>
				</div>
				${this.status_pill(task || { bd_status: registration.reg_status })}
			</div>
			<div class="sc-form-section bdr-registration">
				<div class="sc-form-section-header">
					<h2>${__('Registration')}</h2>
					<span class="bdr-pill">${__('Once per client')}</span>
				</div>
				<p class="text-muted small">${__('The company registers with this client one time. GBS packages open only after this is Completed or Qualified.')}</p>
				<div class="bdr-form"></div>
				${documents || `<p class="text-muted small">${__('This Registration Task belongs to another person.')}</p>`}
			</div>
		`;
	}

	packages_html() {
		const reason = this.data.package_block_reason;
		const packages = this.data.packages;
		const note = reason || (packages.length ? __('Each row is one Task. Click a row to open it.') : __('No GBS yet.'));
		return `
			<div class="sc-form-section">
				<div class="sc-form-section-header">
					<h2>${__('GBS package stages')}</h2>
					<button class="sc-add-row-btn bdr-right" data-action="add-package" ${reason ? 'disabled' : ''}>+ ${__('GBS')}</button>
				</div>
				<p class="text-muted small">${this.esc(note)}</p>
				${packages.length ? this.stages_table(packages) : ''}
			</div>
		`;
	}

	stages_table(packages) {
		const heads = ['#', __('Stage'), __('Owner'), __('Category'), __('Status'),
			__('Submission'), __('Expected'), __('Completed On'), __('Expires On')];
		return `
			<div class="sc-table-wrap"><table class="sc-child-table">
				<thead><tr>${heads.map((head) => `<th>${head}</th>`).join('')}</tr></thead>
				<tbody>${packages.map((row) => this.package_rows(row)).join('')}</tbody>
			</table></div>
		`;
	}

	package_rows(package_row) {
		const stages = package_row.stages.map((stage) => `
			<tr class="bdr-click" data-action="open-task" data-task="${this.esc(stage.name)}" title="${this.esc(stage.name)}">
				<td>${this.stage_icon(stage)}</td>
				<td>${this.stage_label(stage)}</td>
				<td>${this.esc(stage.owner_name)}</td>
				<td>${this.esc(package_row.category)}</td>
				<td>${this.status_pill(stage)}</td>
				${['bd_submission_date', 'exp_end_date', 'bd_completed_on', 'bd_expires_on']
					.map((fieldname) => `<td>${this.date(stage[fieldname])}</td>`).join('')}
			</tr>
		`).join('');
		return `
			<tr class="bdr-package"><td colspan="9">
				<span class="text-muted small">${__('GBS')}:</span>
				<b>${this.esc(package_row.gbs)}</b>
				<span class="text-muted small">${this.esc([package_row.category, package_row.assigned_to_name].filter(Boolean).join(' · '))}</span>
				<span class="bdr-code">${this.esc(package_row.name)}</span>
			</td></tr>
			${stages || `<tr class="sc-no-data-row"><td colspan="9">${__('No stages yet')}</td></tr>`}
			<tr class="bdr-add"><td colspan="9">
				<div class="bdr-row-actions bdr-right">
					${crm_customization.BDExcelUpload.buttons_html('stages', `data-package="${this.esc(package_row.name)}"`)}
					<button class="sc-add-row-btn" data-action="add-stage" data-package="${this.esc(package_row.name)}">+ ${__('Add row')}</button>
				</div>
			</td></tr>
			${package_row.projects ? this.linked_projects_row(package_row) : ''}
		`;
	}

	/** Read only: the BD GBS tab, which has its own table, adds and removes the links. */
	linked_projects_row(package_row) {
		const chips = package_row.projects.map((row) => (row.can_open
			? `<button class="bdr-chip" data-action="open-project" data-project="${this.esc(row.name)}" title="${this.esc([row.name, __(row.status)].join(' · '))}">${this.esc(row.project_name)} ↗</button>`
			: `<span class="bdr-code" title="${__('You have no access to this Project.')}">${this.esc(row.name)}</span>`));
		return `
			<tr class="bdr-linked"><td colspan="9"><div class="bdr-row">
				<b>${__('Linked Projects')}</b>
				${chips.join('') || `<span class="bdr-note">${__('None yet')}</span>`}
				<button class="btn-link bdr-note" data-action="open-record" data-tab="bd_gbs" data-name="${this.esc(package_row.name)}">${__('Manage in BD GBS')}</button>
			</div></td></tr>
		`;
	}

	follow_ups_html() {
		const labels = Object.fromEntries(this.stage_options().map((option) => [option.value, option.label]));
		const all = this.data.follow_ups;
		const rows = all.filter((row) => !this.follow_up_stage || row.parent === this.follow_up_stage);
		const chip = (task, label, count) => `
			<button class="bdr-chip ${task === this.follow_up_stage ? 'active' : ''}" data-action="filter-follow-ups" data-task="${this.esc(task)}">
				${this.esc(label)} (${count})
			</button>`;
		const chips = Object.keys(labels)
			.map((task) => [task, all.filter((row) => row.parent === task).length])
			.filter(([, count]) => count)
			.map(([task, count]) => chip(task, labels[task], count));
		const heads = ['#', __('Stage'), __('Date'), __('Party'), __('Type'), __('Feedback'), __('By')];
		const body = rows.map((row, index) => `
			<tr>
				<td>${index + 1}</td>
				<td>${this.esc(labels[row.parent])}</td>
				<td>${this.date(row.follow_up_date)}</td>
				<td>${this.esc([row.party, row.department].filter(Boolean).join(' · '))}</td>
				<td>${this.esc(row.follow_up_type)}</td>
				<td>${this.esc(row.feedback)}</td>
				<td>${this.esc(row.added_by_name)}</td>
			</tr>
		`).join('');
		return `
			<div class="sc-form-section bdr-follow-ups">
				<div class="sc-form-section-header">
					<h2>${__('Follow-ups')}</h2>
				</div>
				<div class="bdr-row">${chip('', __('All'), all.length)}${chips.join('')}</div>
				<div class="sc-table-wrap"><table class="sc-child-table">
					<thead><tr>${heads.map((head) => `<th>${head}</th>`).join('')}</tr></thead>
					<tbody>${body || `<tr class="sc-no-data-row"><td colspan="7">${__('No follow-ups yet')}</td></tr>`}</tbody>
				</table></div>
				<div class="bdr-add-bar">
					${crm_customization.BDExcelUpload.buttons_html('follow-ups', Object.keys(labels).length ? '' : 'disabled')}
					<button class="sc-add-row-btn" data-action="add-follow-up" ${Object.keys(labels).length ? '' : 'disabled'}>+ ${__('Add row')}</button>
				</div>
			</div>
		`;
	}

	/** Names such as "Civil / #2 Prequalification / Omar". */
	stage_options() {
		const task = this.data.registration_task;
		const options = task ? [{ value: task.name, label: __('Registration') }] : [];
		this.data.packages.forEach((package_row) => package_row.stages.forEach((stage) => options.push({
			value: stage.name,
			label: `${package_row.gbs} / #${stage.attempt} ${__(stage.bd_stage)} / ${stage.owner_name}`,
		})));
		return options;
	}

	/** A tick or a cross when closed, else the number of this stage in its GBS. */
	stage_icon(stage) {
		const tone = crm_customization.bd_status_tone(stage.bd_status);
		const is_closed = ['Completed', 'Qualified', 'Not Qualified', 'Rejected', 'Cancelled'].includes(stage.bd_status);
		const kind = frappe.scrub(stage.bd_stage).replace(/_/g, '-');
		const mark = is_closed ? (tone === 'good' ? '✓' : '✕') : stage.attempt || 1;
		return `<span class="bdr-icon ${kind}">${mark}</span>`;
	}

	/** Such as "#2 Prequalification", "PQ Project · Ras Tanura" or "RFQ · RFQ-2291 ↳ 1". */
	stage_label(stage) {
		const [name, detail] = {
			'PQ Project': [__('PQ Project'), stage.project_name],
			'RFQ Invitation': [stage.bd_rfq_no ? __('RFQ') : __('RFQ Invitation'), stage.bd_rfq_no],
		}[stage.bd_stage] || [__(stage.bd_stage)];
		// The tick hides the number, so a repeated stage says it in words.
		const number = stage.attempt > 1 ? `#${stage.attempt} ` : '';
		const sub_tasks = stage.sub_tasks
			? ` <span class="bdr-note" title="${__('Sub-tasks')}">↳ ${stage.sub_tasks}</span>` : '';
		return this.esc(number + [name, detail].filter(Boolean).join(' · ')) + sub_tasks;
	}

	status_pill(stage) {
		const tone = crm_customization.bd_status_tone(stage.bd_status);
		return `<span class="bdr-pill ${tone}">${this.esc(__(stage.bd_status))}</span>`
			+ (stage.overdue ? `<span class="bdr-pill bad">${__('Overdue')}</span>` : '');
	}

	/** A link that opens the record in its own BD tab. */
	record_link(tab, name, label) {
		return `<button class="bdr-chip" data-action="open-record" data-tab="${tab}" data-name="${this.esc(name)}">${this.esc(label)} ↗</button>`;
	}

	date(value) { return value ? this.esc(frappe.datetime.str_to_user(value)) : '—'; }

	static counts_html(counts) {
		return Object.entries(counts).map(([stage, count]) => `
			<div class="bdr-count">
				<div class="text-muted small">${__(stage)}</div>
				<b>${count.done}<small> / ${count.total}</small></b>
				<span class="small">${__('done')} · ${count.open} ${__('open')}
				${count.overdue ? `· <span class="bdr-overdue">${count.overdue} ${__('overdue')}</span>` : ''}
				${count.unsuccessful ? `· ${count.unsuccessful} ${__('unsuccessful')}` : ''}</span>
			</div>
		`).join('');
	}
};

crm_customization.BD_REGISTRATION_CSS = `
	.bdr-counts { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin-bottom: 16px; }
	.bdr-count { background: #fff; border: 1px solid #e2e6ea; border-radius: 8px; padding: 10px 14px; color: #374151; }
	.bdr-count b { font-size: 20px; margin-right: 8px; }
	.bdr-overdue { color: #b91c1c; font-weight: 600; }
	.bdr-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
	.bdr-right { margin-left: auto; float: right; }
	.bdr-row-actions { display: flex; gap: 8px; }
	.bdr-pill { font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 10px; background: #eff6ff; color: #1d4ed8; white-space: nowrap; margin-right: 4px; }
	.bdr-pill.good { background: #f0fdf4; color: #15803d; }
	.bdr-pill.bad { background: #fef2f2; color: #b91c1c; }
	.bdr-chip { font-size: 11.5px; padding: 3px 10px; border-radius: 12px; border: 1px solid #d1d5db; background: #fff; color: #374151; }
	.bdr-chip.active { background: #1d4ed8; border-color: #1d4ed8; color: #fff; }
	#bdr-list-body .sc-list-item-meta, #bdg-list-body .sc-list-item-meta, #bdt-list-body .sc-list-item-meta { display: block; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.bdt-filters { display: flex; gap: 6px; margin-top: 8px; }
	.bdt-filters select { flex: 1; min-width: 0; font-size: 11.5px; padding: 3px 4px; border: 1px solid #d1d5db; border-radius: 6px; background: transparent; color: inherit; }
	.bdr-click { cursor: pointer; }
	.bdr-package td { background: #f8fafc; }
	.bdr-body .sc-add-row-btn:disabled { opacity: 0.5; cursor: not-allowed; }
	.bdr-form textarea { height: 60px !important; }
	.bdr-form .form-section { padding: 0; border: 0; }
	[data-theme="dark"] .bdr-count { background: #1e2533; border-color: #2d3748; color: #e2e8f0; }
	[data-theme="dark"] .bdr-package td { background: #232c3d; }
`;
