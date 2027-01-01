// Copyright (c) 2026, Finbyz and contributors
// For license information, please see license.txt
//
// One BD task to look at, for the BD Task Center. It has no inputs: a new task
// is changed in its own form, and an old one is read only.

frappe.provide('crm_customization');

crm_customization.BDTaskDetails = class {
	constructor($host, open_task) {
		this.$host = $host;
		this.request = 0;
		$host.on('click', '[data-task]', (e) => open_task(e.currentTarget.dataset.task));
		this.clear();
	}

	/** Also drops an answer that is still on its way. */
	clear(text) {
		this.request++;
		this.message(text || __('Select a task on the left to see it here.'));
	}

	message(text) {
		this.$host.html(`<div class="bdu-empty">${this.esc(text)}</div>`);
	}

	/** `item` is the row of the tree. */
	show(item) {
		const request = ++this.request;
		const is_old = item.kind === 'Old';
		const method = is_old
			? ['page.bd_task_center.bd_task_center.get_bd_task', { serial_number: item.id }]
			: ['bd.task_api.get_task_page', { name: item.id }];
		return frappe.call({ method: 'crm_customization.crm_customization.' + method[0], args: method[1] }).then(
			(r) => {
				// Only the last task that was clicked counts.
				if (request !== this.request || !r.message) return;
				this.$host.html(is_old ? this.old_html(item, r.message) : this.new_html(item, r.message));
			},
			() => request === this.request && this.message(__('This task could not be opened.')),
		);
	}

	old_html(item, row) {
		return this.head_html(item, row.overdue, this.link('Subsidairy Company', row.subsidiary_company, __('Open Subsidiary Company'), 'bdu-btn'))
			+ this.facts_html([
				[__('Subsidiary company'), this.link('Subsidairy Company', row.subsidiary_company, row.subsidiary_name)],
				[__('Client'), this.link('Customer', row.client, row.client_name)],
				[__('Business Request'), this.link('Business Request', row.bd_task_reference)],
				[__('Assigned to'), this.esc(row.owner_name)],
				[__('GBS'), this.esc(row.gbs)],
				[__('Category'), this.esc(row.category)],
				[__('Vendor no.'), this.esc(row.vendor_no)],
				[__('Project'), this.link('Project', row.project_name)],
				[__('Request raised'), this.date(row.request_raised_date)],
				[__('Date received'), this.date(row.date_received)],
				[__('Expected completion'), this.date(row.expected_completion_date)],
				[__('Submission date'), this.date(row.submission_date)],
				[__('Expires on'), this.date(row.expires_on)],
				[__('Registration'), this.esc(row.reg)],
				[__('Registration status'), this.esc(row.registration_status)],
				[__('PQ'), this.esc(row.p_q)],
				[__('PQ Project'), this.esc(row.pq_project)],
				[__('Service in SAP'), this.esc(row.service_in_sap)],
				[__('Reason'), this.esc(row.reason), true],
			])
			+ this.table_html(__('Follow-ups'), [__('Date'), __('Type'), __('Feedback')], row.follow_ups.map((f) => [
				this.date(f.follow_up_date), this.esc(f.type_of_follow_up), this.esc(f.feedback),
			]));
	}

	new_html(item, data) {
		const { task, registration, package: gbs } = data;
		const head = this.head_html(item, task.overdue, this.link('Task', task.name, __('Open Task'), 'bdu-btn is-primary'));
		const where = [
			[__('Subsidiary company'), this.link('Subsidairy Company', registration.subsidiary_company)],
			[__('Client'), this.link('Customer', registration.client, item.client_name)],
			[__('BD Registration'), this.link('BD Registration', registration.name)],
			[__('GBS'), gbs ? this.link('BD GBS', gbs.name, gbs.gbs) : ''],
		];
		if (task.parent_task) {
			return head + this.facts_html([
				[__('Part of'), `<a href="#" data-task="${this.esc(task.parent_task)}" onclick="return false">${this.esc(task.parent_subject)}</a>`],
				[__('Assigned to'), this.esc(task.assignee_name)],
				[__('Stage owner'), this.esc(task.owner_name)],
				[__('Expected completion'), this.date(task.exp_end_date)],
				...where,
			]);
		}
		const is_rfq = task.bd_stage === 'RFQ Invitation';
		return head
			+ this.facts_html([
				...where,
				[__('Assigned to'), this.esc(task.owner_name)],
				[__('Request raised'), this.date(task.bd_request_raised_date)],
				[__('Date received'), this.date(task.exp_start_date)],
				[__('Expected completion'), this.date(task.exp_end_date)],
				[__('Submission date'), this.date(task.bd_submission_date)],
				[__('Completed on'), this.date(task.bd_completed_on)],
				...(is_rfq
					? [[__('RFQ no.'), this.esc(task.bd_rfq_no)], [__('RFQ received on'), this.date(task.bd_rfq_received_on)]]
					: [[__('Expires on'), this.date(task.bd_expires_on)]]),
				...(task.bd_project ? [[__('Project'), this.link('Project', task.bd_project)]] : []),
				[__('Reason'), this.esc(task.bd_reason), true],
				[__('Remarks'), this.esc(task.bd_remarks), true],
			])
			+ this.checks_html(__('Required documents'), task.checks)
			+ this.checks_html(__('Steps'), task.steps)
			+ this.table_html(__('Sub-tasks'), [__('Task'), __('Assigned to'), __('Status'), __('Expected')], data.sub_tasks.map((row) => [
				`<a href="#" data-task="${this.esc(row.name)}" onclick="return false">${this.esc(row.subject)}</a>`,
				this.esc(row.assignee_name), this.pill(row.shown_status, row.state === 'Open' ? 'open' : 'closed') + (row.overdue ? ' ' + this.late() : ''),
				this.date(row.exp_end_date),
			]))
			+ (is_rfq ? this.table_html(__('Projects'), [__('Project'), __('Bid submitted'), __('Award status'), __('Value (SAR)'), __('Main contractor')],
				data.projects.map((row) => [
					this.esc(row.project_name), this.date(row.bid_submitted_on), this.esc(row.award_status),
					row.contract_value ? this.esc(format_number(row.contract_value, null, 2)) : '', this.esc(row.main_contractor),
				])) : '')
			+ this.table_html(__('Follow-ups'), [__('Date'), __('Party'), __('Type'), __('Feedback'), __('By')], data.follow_ups.map((row) => [
				this.date(row.follow_up_date), this.esc([row.party, row.department].filter(Boolean).join(' · ')),
				this.esc(row.follow_up_type), this.esc(row.feedback), this.esc(row.added_by_name),
			]));
	}

	// Parts

	head_html(item, overdue, button) {
		const kinds = { New: __('BD Task'), Old: __('Old task, read only'), Sub: __('Sub-task') };
		return `
			<div class="btc-detail-head">
				<div>
					<h2>${item.number > 1 ? `#${item.number} ` : ''}${this.esc(item.title)}</h2>
					<div class="btc-pills">
						${this.pill(item.status || __('No status'), item.outcome)}
						${overdue ? this.late() : ''}
						${item.kind === 'Sub' ? '' : `<span class="bdu-pill">${this.esc(__(item.stage) || __('No stage'))}</span>`}
						<span class="bdu-none">${kinds[item.kind]} · ${this.esc(item.id)}</span>
					</div>
				</div>
				${button}
			</div>`;
	}

	/** Facts without a value are left out, except the few a reader looks for. */
	facts_html(facts) {
		const always = [__('Assigned to'), __('Expected completion')];
		return `<dl class="btc-facts">${facts.filter(([label, value]) => value || always.includes(label)).map(([label, value, is_long]) => `
			<div class="${is_long ? 'is-long' : ''}"><dt>${label}</dt><dd>${value || `<span class="bdu-none">${__('Not set')}</span>`}</dd></div>`).join('')}</dl>`;
	}

	checks_html(title, rows) {
		if (!rows.length) return '';
		const done = rows.filter((row) => row.completed).length;
		return `
			<div class="btc-section">
				<h3>${title} <span>${__('{0} of {1} done', [done, rows.length])}</span></h3>
				<ul class="btc-checks">${rows.map((row) => `<li class="${row.completed ? 'is-done' : ''}"><span>${this.esc(row.label)}</span></li>`).join('')}</ul>
			</div>`;
	}

	table_html(title, heads, rows) {
		if (!rows.length) return '';
		return `
			<div class="btc-section">
				<h3>${title} <span>${rows.length}</span></h3>
				<div class="bdu-table-wrap"><table class="bdu-table">
					<thead><tr>${heads.map((head) => `<th>${head}</th>`).join('')}</tr></thead>
					<tbody>${rows.map((cells) => `<tr>${cells.map((cell) => `<td>${cell || '<span class="bdu-none">-</span>'}</td>`).join('')}</tr>`).join('')}</tbody>
				</table></div>
			</div>`;
	}

	link(doctype, name, label, cls) {
		if (!name) return '';
		return `<a class="${cls || ''}" href="${this.esc(frappe.utils.get_form_link(doctype, name))}">${this.esc(label || name)}</a>`;
	}

	late() { return `<span class="bdu-pill is-bad">${__('Overdue')}</span>`; }
	pill(status, outcome) { return this.constructor.pill(status, outcome); }
	date(value) { return value ? this.esc(frappe.datetime.str_to_user(value)) : ''; }
	esc(value) { return frappe.utils.escape_html(value === null || value === undefined ? '' : String(value)); }

	static pill(status, outcome) {
		const tones = { won: 'is-good', lost: 'is-bad', closed: 'is-good' };
		const started = !['Not Started', 'Open'].includes(status) && outcome === 'open';
		const tone = status === 'Cancelled' ? 'is-bad' : tones[outcome] || (started ? 'is-info' : '');
		return `<span class="bdu-pill ${tone}">${frappe.utils.escape_html(__(status))}</span>`;
	}

	static stage_color(stage) {
		return {
			'Registration': 'var(--stage-registration)',
			'Prequalification': 'var(--stage-pq)',
			'PQ Project': 'var(--stage-pq-project)',
			'RFQ Invitation': 'var(--stage-rfq)',
		}[stage] || 'var(--cc-line-strong)';
	}
};
