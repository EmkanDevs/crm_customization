// Copyright (c) 2026, Finbyz and contributors
// For license information, please see license.txt
//
// Shared shell of the BD Registration, BD GBS and BD Tasks tabs: header
// buttons, stage counters, Working Context, unsaved edits and reloading.
//
// A tab defines the usual list methods, plus:
//
//   page_method()  -> server method that returns the page of one record
//   render_page()  -> draw `this.data` into `this.$body`
//   save()         -> save the form, then call `this.after_save(name)`
//   actions()      -> extra click handlers, keyed by `data-action`
//   new_form()     -> { title, note, fields, values, method } of New Entry

frappe.provide('crm_customization');

crm_customization.BDCCStagePane = class extends crm_customization.BDCCListPane {
	constructor(controller, $panel) {
		super(controller, $panel);
		this.controller = controller;
		this.$panel = $panel;
		this.follow_context();
		this._saved_doc = '';
		this._loading = false;
		this._load_request = 0;
		this._counts_request = 0;
		this.dialogs = new crm_customization.BDTaskDialogs(
			() => this.after_save(this._saved_doc),
			(task) => this.open_in_tab('bd_tasks', task)
		);
	}

	page_method() { return ''; }
	render_page() {}
	save() {}
	actions() { return {}; }
	new_form() { return null; }
	/** The status behind the row's badge, untranslated; empty when the badge is not a status. */
	list_row_status() { return ''; }

	render() {
		this.add_styles();
		const button = (action, label, style) => `
			<button class="sc-btn sc-btn-${style}" data-action="${action}">${label}</button>`;
		this.$panel.html(`
			<div class="bdr-counts"></div>
			<div class="sc-split">
				${this.list_pane_html()}
				<section class="sc-split-right">
					<div class="sc-header-btns">
						${button('open-doctype', __('Open Original DocType'), 'outline')}
						<button class="sc-btn sc-btn-outline" id="${this.list_prefix()}-new-entry">${__('New Entry')}</button>
						${button('next', __('Next'), 'outline')}
						${button('save', __('Save'), 'primary')}
					</div>
					<div class="bdr-body"></div>
				</section>
			</div>
		`);
		this.$body = this.$panel.find('.bdr-body');
		this.wire_actions();
		this.mount_list_pane();
		this.load_counts();
	}

	/** The controller calls this when the user comes back to the tab. */
	on_tab_shown() {
		this.follow_context();
		this.close_page_outside_context();
		this.load_list();
		this.load_counts();
		if (this._saved_doc && !this.is_dirty()) this.load_list_record(this._saved_doc);
	}

	/** Fills the list from a server method instead of a plain doctype list. */
	fetch_list(method, args) {
		const request = ++this._list_request;
		this._applied_scope = JSON.stringify(this.list_filters());
		this.update_list_scope_label();

		const $refresh = this.$panel.find('.sc-list-refresh').addClass('sc-spinning');
		const show = (rows, message) => {
			if (request !== this._list_request) return;
			$refresh.removeClass('sc-spinning');
			this._list_data = rows;
			this.render_list(message);
		};
		return frappe.xcall(method, {
			subsidiary: this._current_subsidiary,
			client: this._current_customer,
			...args,
		}).then((rows) => show(rows), () => show([], __('Could not load the list.')));
	}

	/** Color the status badges of the shared list. */
	render_list(message) {
		super.render_list(message);
		const statuses = new Map((this._list_data || []).map((row) => [String(row.name), this.list_row_status(row)]));
		this.$panel.find('.sc-list-item').each((_, item) => {
			const status = statuses.get(item.dataset.name);
			if (status) $(item).find('.sc-list-item-badge').addClass(crm_customization.bd_status_tone(status));
		});
	}

	// Records

	load_list_record(name) {
		const request = ++this._load_request;
		this._loading = true;
		return Promise.all([
			frappe.xcall(this.page_method(), { name }),
			crm_customization.load_bd_owners(),
		])
			.then(([data]) => {
				if (request !== this._load_request) return;
				this._saved_doc = name;
				this.data = data;
				this.form = null;
				this.entry = null;
				this.render_page();
				this.set_active_list_item(name);
			})
			.finally(() => {
				if (request === this._load_request) this._loading = false;
			});
	}

	/** New Entry: an empty form in the right pane, saved by the header's Save. */
	new_list_record() {
		const request = ++this._load_request;
		this._loading = false;
		return crm_customization.load_bd_owners().then(() => {
			if (request !== this._load_request) return;
			this.data = null;
			this._saved_doc = '';
			this.entry = this.new_form();
			this.set_active_list_item('');
			crm_customization.show_form_pane(this.$panel);
			this.$panel.find('[data-action="save"]').show();
			this.$body.html(`
				<div class="sc-form-section">
					<div class="sc-form-section-header"><h2>${this.entry.title}</h2></div>
					<p class="text-muted small">${this.entry.note}</p>
					<div class="bdr-form"></div>
				</div>
			`);
			this.make_form(this.entry.fields);
		});
	}

	save_new_entry() {
		const values = this.form.get_values();
		if (values) this.save_form(frappe.xcall(this.entry.method, this.entry.args ? this.entry.args(values) : values));
	}

	open_record(name) {
		crm_customization.show_form_pane(this.$panel);
		return this.load_list_record(name);
	}

	open_in_tab(tab, name) {
		this.when_clean(() => {
			this.controller.switch_tab(tab);
			this.controller.sections[tab].open_record(name);
		});
	}

	after_save(name) {
		this.load_counts();
		return name ? this.open_record(name).then(() => this.load_list()) : this.load_list();
	}

	// Working Context

	/** The header owns the scope: the list, the counters and the open page only follow it. */
	follow_context() {
		const { subsidiary, customer, business_request } = this.controller._wc;
		this._current_subsidiary = subsidiary || '';
		this._current_customer = customer || '';
		this._current_business_request = business_request || '';
	}

	/** × removes the whole context, or the counters would still count the old one. */
	clear_list_scope() { this.controller.clear_working_context(); }

	list_scope_parts() { return [this._current_subsidiary, this._current_customer]; }
	counts_scope() { return JSON.stringify(this.list_scope_parts()); }

	on_subsidiary_change(value) { this.change_context('_current_subsidiary', value); }
	on_customer_change(value) { this.change_context('_current_customer', value); }
	on_business_request_change(value) {
		this._current_business_request = value || '';
		this.refresh_new_entry();
	}

	change_context(key, value) {
		if (this[key] === (value || '') && this._counts_scope === this.counts_scope()) return;
		this[key] = value || '';
		this.on_working_context_change();
		this.load_counts();
		this.close_page_outside_context();
		this.refresh_new_entry();
	}

	/** An untouched New Entry follows the context, a started one is left alone. */
	refresh_new_entry() {
		if (this.entry && !this.is_dirty()) this.new_list_record();
	}

	context_filters() {
		const filters = [];
		if (this._current_subsidiary) filters.push(['subsidiary_company', '=', this._current_subsidiary]);
		if (this._current_customer) filters.push(['client', '=', this._current_customer]);
		return filters;
	}

	list_filters() { return this.context_filters(); }

	close_page_outside_context() {
		const shown = this.data && this.data.registration;
		if (!shown) return;
		const matches = (!this._current_subsidiary || shown.subsidiary_company === this._current_subsidiary)
			&& (!this._current_customer || shown.client === this._current_customer);
		if (matches) return;
		this.data = null;
		this.form = null;
		this._saved_doc = '';
		this.$body.empty();
		this.set_active_list_item('');
		crm_customization.hide_form_pane(this.$panel);
	}

	// Actions

	wire_actions() {
		const doctype = this.list_doctype();
		const actions = {
			'open-doctype': () => frappe.set_route(...(this._saved_doc
				? ['Form', doctype, this._saved_doc] : ['List', doctype])),
			'next': () => this.controller.go_next_tab(),
			'save': () => {
				if (this.entry) this.save_new_entry();
				else if (this.data) this.save();
			},
			'open-task': ($el) => this.when_clean(() => this.dialogs.edit_stage($el.data('task'))),
			'open-record': ($el) => this.open_in_tab($el.data('tab'), $el.data('name')),
			'open-project': ($el) => this.when_clean(() => {
				this.controller.switch_tab('project');
				this.controller.sections.project.select_from_list(String($el.data('project')));
			}),
			...this.actions(),
		};
		this.$panel.on('click', '[data-action]', (e) => {
			// A button inside a clickable row runs only its own action.
			if ($(e.target).closest('[data-action]')[0] !== e.currentTarget) return;
			const $el = $(e.currentTarget);
			if (!$el.prop('disabled')) actions[$el.data('action')]($el);
		});
		this.$panel.on('click', '.sc-list-refresh', () => this.load_counts());
		this.$panel.on('click', `#${this.list_prefix()}-new-entry`, () => this.when_clean(() => this.new_list_record()));
	}

	/** Runs `request`, then reloads the page from the saved record. */
	save_form(request) {
		const $button = this.$panel.find('[data-action="save"]').prop('disabled', true);
		request
			.then((result) => {
				frappe.show_alert({ message: __('Saved'), indicator: 'green' });
				this.after_save(this.entry ? result : this._saved_doc);
			})
			.catch(() => {}) // Frappe has already shown the error
			.finally(() => $button.prop('disabled', false));
	}

	// Form

	make_form(fields) {
		this.form_fields = fields;
		// The work fields of a stage read in rows, the other forms in columns.
		this.$body.find('.bdr-form').toggleClass('bdr-field-grid', fields.some((df) => df.fieldname === 'bd_status'));
		this.form = new frappe.ui.FieldGroup({ fields, body: this.$body.find('.bdr-form')[0] });
		this.form.make();
		this.form.set_values(this.baseline_values());
	}

	baseline_values() { return this.entry ? this.entry.values : this.saved_values(); }

	saved_values() { return {}; }

	/** Every window reloads the page when it saves, which would drop unsaved edits. */
	when_clean(action) {
		if (!this.is_dirty()) return action();
		this.confirm_discard_changes(() => {
			this.reset_after_discard();
			action();
		});
	}

	/** Compare with the saved values: Frappe controls fire `change` while loading. */
	is_dirty() {
		if (!this.form || this._loading) return false;
		const current = this.form.get_values(true) || {};
		const saved = this.baseline_values();
		// Frappe names a section after its label, so "Steps" would match task.steps.
		const is_input = (df) => df.fieldname && !df.read_only && !df.fieldtype.endsWith('Break');
		return this.form_fields.filter(is_input).some(({ fieldname }) => String(current[fieldname] || '') !== String(saved[fieldname] || ''));
	}

	reset_after_discard() {
		if (this.entry) this.new_list_record();
		else if (this._saved_doc) this.load_list_record(this._saved_doc);
	}

	load_counts() {
		const request = ++this._counts_request;
		this._counts_scope = this.counts_scope();
		frappe.xcall(crm_customization.BD_API + 'get_stage_counts', {
			subsidiary: this._current_subsidiary,
			client: this._current_customer,
		}).then((counts) => {
			if (request !== this._counts_request) return;
			this.$panel.find('.bdr-counts').html(crm_customization.BDRegistrationView.counts_html(counts));
		});
	}

	add_styles() {
		if (document.getElementById('bd-cc-stage-pane-styles')) return;
		const style = document.createElement('style');
		style.id = 'bd-cc-stage-pane-styles';
		style.innerHTML = crm_customization.BD_REGISTRATION_CSS;
		document.head.appendChild(style);
	}
};
