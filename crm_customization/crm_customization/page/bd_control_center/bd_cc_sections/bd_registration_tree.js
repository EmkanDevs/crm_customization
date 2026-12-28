// Copyright (c) 2026, Finbyz and contributors
// For license information, please see license.txt
//
// BD Registration tab with the client's left list: Subsidiary, client card,
// then the registration and the stages of each GBS.

frappe.provide('crm_customization');

crm_customization.BDCCRegistrationTree = class extends crm_customization.BDCCRegistration {
	constructor(controller, $panel) {
		super(controller, $panel);
		this.open_cards = new Set();
		this.closed_companies = new Set();
		this.status_filter = '';
	}

	list_search_hint() { return __('Search client, REG or GBS'); }
	list_match(row) {
		return [row.name, row.client, row.subsidiary_company, row.vendor_no, ...row.packages.flatMap((gbs) => [gbs.name, gbs.gbs])]
			.filter(Boolean).join(' ');
	}

	mount_list_pane() {
		this.$panel.find('.sc-split').addClass('bdr-tree-split');
		this.$panel.find('.sc-list-tools').after(crm_customization.BDTreeView.tools_html());
		this.$panel.on('change', '.bdr-tree-status', (e) => {
			this.status_filter = e.target.value;
			this.render_list();
		});
		super.mount_list_pane();
	}

	load_list() {
		return this.fetch_list('crm_customization.crm_customization.bd.registration_tree.get_registration_tree');
	}

	actions() {
		return {
			...super.actions(),
			'new-registration': () => this.when_clean(() => this.new_list_record()),
			'tree-company': ($el) => this.toggle(this.closed_companies, String($el.data('name'))),
			'tree-card': ($el) => {
				const name = $el.data('name');
				if (name === this._saved_doc) this.toggle(this.open_cards, name);
				else this.select_from_list(name);
			},
			'tree-stage': ($el) => this.open_stage($el.data('registration'), $el.data('task')),
			'tree-all': () => {
				if (this.open_cards.size) this.open_cards.clear();
				else this._list_data.forEach((row) => this.open_cards.add(row.name));
				this.render_list();
			},
		};
	}

	toggle(names, name) {
		if (!names.delete(name)) names.add(name);
		this.render_list();
	}

	/** Shows the client's page behind the stage window. */
	open_stage(registration, task) {
		this.when_clean(() => {
			const shown = registration === this._saved_doc ? Promise.resolve() : this.open_record(registration);
			shown.then(() => this.dialogs.edit_stage(task));
		});
	}

	_filtered_list() {
		const has_status = (stage) => (this.status_filter === 'Overdue' ? stage.overdue : stage.bd_status === this.status_filter);
		return super._filtered_list().filter((row) => !this.status_filter
			|| [row.task, ...row.packages.flatMap((gbs) => gbs.stages)].filter(Boolean).some(has_status));
	}

	render_list(message) {
		const rows = this._filtered_list();
		this.$panel.find('.sc-list-count').text(rows.length);
		const empty = message || (this._list_query || this.status_filter ? __('No matching record.') : this.list_empty_message());
		this.$panel.find('.sc-list-body').html(rows.length
			? new crm_customization.BDTreeView(rows, this).html()
			: `<div class="sc-list-empty">${frappe.utils.escape_html(empty)}</div>`);
	}

	/** The open record is always unfolded, and scrolled into sight when it changes. */
	set_active_list_item(name) {
		const is_same = name === this._active_list_item;
		this._active_list_item = name || '';
		if (name) this.open_cards.add(name);
		this.render_list();
		const box = this.$panel.find('.sc-list-body')[0];
		const card = this.$panel.find('.bdr-card.current')[0];
		if (!card || is_same) return;
		const outside = card.offsetTop < box.scrollTop || card.offsetTop + card.offsetHeight > box.scrollTop + box.clientHeight;
		if (outside) box.scrollTop = card.offsetTop - 8;
	}
};

crm_customization.BDTreeView = class extends crm_customization.BDRegistrationView {
	constructor(rows, { open_cards, closed_companies, _active_list_item }) {
		super(null);
		this.rows = rows;
		this.open_cards = open_cards;
		this.closed_companies = closed_companies;
		this.current = _active_list_item;
	}

	html() {
		const companies = new Map();
		this.rows.forEach((row) => companies.set(row.subsidiary_company, [...(companies.get(row.subsidiary_company) || []), row]));
		return [...companies].map(([company, rows]) => this.company_html(company, rows)).join('');
	}

	company_html(company, rows) {
		const is_open = !this.closed_companies.has(company);
		const { subsidiary_code: code } = rows[0];
		return `
			<button type="button" class="bdr-company" data-action="tree-company" data-name="${this.esc(company)}" aria-expanded="${is_open}">
				<span class="bdr-chevron"></span>
				<span class="bdr-grow">
					<b>${this.esc(company)}</b> ${code ? `<span class="bdr-code">${this.esc(code)}</span>` : ''}
					<span class="bdr-note">${rows.length === 1 ? __('1 client') : __('{0} clients', [rows.length])}</span>
				</span>
			</button>
			${is_open ? rows.map((row) => this.card_html(row)).join('') : ''}`;
	}

	card_html(row) {
		const is_open = this.open_cards.has(row.name);
		const note = [`${__('GBS')} ${row.packages.length}`, row.vendor_no && `${__('Vendor')} ${row.vendor_no}`];
		return `
			<div class="bdr-card ${is_open ? 'open' : ''} ${row.name === this.current ? 'current' : ''}">
				<button type="button" class="bdr-card-head" data-action="tree-card" data-name="${this.esc(row.name)}" aria-expanded="${is_open}">
					<span class="bdr-grow">
						<span class="bdr-id">${this.esc(row.name)}</span>
						<b>${this.esc(row.client)}</b>
						<span class="bdr-note">${this.esc(note.filter(Boolean).join(' · '))}</span>
					</span>
					${this.status_pill({ bd_status: row.reg_status })}
					<span class="bdr-percent" style="--done: ${Number(row.percent)}%" title="${__('Stages completed')}">${Number(row.percent)}%</span>
				</button>
				${is_open ? this.card_body_html(row) : ''}
			</div>`;
	}

	card_body_html(row) {
		const registration = row.task
			? this.stage_html(row.task, `data-action="tree-card" data-name="${this.esc(row.name)}"`)
			: `<p class="bdr-note">${__('This Registration Task belongs to another person.')}</p>`;
		const no_gbs = ['Completed', 'Qualified'].includes(row.reg_status)
			? __('No GBS yet.') : __('GBS opens after the registration is Completed or Qualified.');
		return `
			<div class="bdr-card-body">
				<div class="bdr-group">${__('Registration · once')}</div>
				${registration}
				${row.packages.map((gbs) => this.package_html(row, gbs)).join('') || `<p class="bdr-note">${no_gbs}</p>`}
			</div>`;
	}

	package_html(row, gbs) {
		const stages = gbs.stages.map((stage) => this.stage_html(
			stage, `data-action="tree-stage" data-registration="${this.esc(row.name)}" data-task="${this.esc(stage.name)}"`
		));
		return `
			<button type="button" class="bdr-group bdr-group-gbs" data-action="open-record" data-tab="bd_gbs" data-name="${this.esc(gbs.name)}" title="${__('Open this GBS')}">
				<span class="bdr-grow">${this.esc([gbs.gbs, gbs.category].filter(Boolean).join(' · '))}</span>
				<span class="bdr-code">${this.esc(gbs.name)}</span>
			</button>
			${stages.join('') || `<p class="bdr-note">${__('No stages yet')}</p>`}`;
	}

	stage_html(stage, action) {
		const overdue = stage.overdue ? `<span class="bdr-pill bad">${__('Overdue')}</span>` : '';
		return `
			<button type="button" class="bdr-stage" ${action} title="${this.esc(stage.name)}">
				${this.stage_icon(stage)}
				<span class="bdr-grow">${this.stage_label(stage)}</span>
				${overdue}${this.status_pill({ bd_status: stage.bd_status })}
			</button>`;
	}

	static tools_html() {
		const statuses = ['Overdue', ...crm_customization.BD_TASK_STATUSES];
		return `
			<div class="bdt-filters">
				<select class="bdr-tree-status" aria-label="${__('Status')}">
					<option value="">${__('All statuses')}</option>
					${statuses.map((status) => `<option value="${status}">${__(status)}</option>`).join('')}
				</select>
			</div>
			<div class="bdr-tree-tools">
				<button type="button" class="sc-add-row-btn" data-action="tree-all">${__('Expand / collapse')}</button>
				<button type="button" class="sc-btn sc-btn-primary" data-action="new-registration">+ ${__('Registration')}</button>
			</div>`;
	}
};
