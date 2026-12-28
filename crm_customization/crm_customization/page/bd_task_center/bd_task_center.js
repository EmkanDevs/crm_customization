// Copyright (c) 2026, Finbyz and contributors
// For license information, please see license.txt
//
// BD Task Center: the Assigned Task Center layout for BD Tasks.
//
//   Left (25%):  Subsidiary Company -> Client -> BD Task tree
//   Right (75%): the selected BD Task, read only (old BD tasks)
//   Top:         summary cards by Stage (progress) and Overdue
//
// A BD Task is a row of Subsidairy Company > Task Registered. Rows are keyed
// by Serial Number (BD-Task-00001). Server side: bd_task_center.py.

{% include "crm_customization/crm_customization/page/bd_control_center/bd_cc_sections/section_base_styles.js" %}
{% include "crm_customization/crm_customization/page/bd_control_center/bd_cc_sections/section_list_pane.js" %}
{% include "crm_customization/crm_customization/page/bd_control_center/bd_cc_sections/bd_task_fields.js" %}

frappe.provide('crm_customization');

const BTC_METHOD = 'crm_customization.crm_customization.page.bd_task_center.bd_task_center.';

frappe.pages['bd-task-center'] = frappe.pages['bd-task-center'] || {};
frappe.pages['bd-task-center'].on_page_load = function (wrapper) {
	const page = frappe.ui.make_app_page({
		parent: wrapper,
		title: __('BD Task Center'),
		single_column: true,
	});
	wrapper.bd_task_center = new crm_customization.BDTaskCenter(page);
};

// ─────────────────────────────────────────────────────────────────────────
//  Page controller: navbar filters, summary cards, data loading
// ─────────────────────────────────────────────────────────────────────────
crm_customization.BDTaskCenter = class {
	constructor(page) {
		this.page = page;
		this.filters = {
			view: 'all',              // 'all' | 'assigned_to'
			user: frappe.session.user,
			from_date: '',
			to_date: '',
			due_by: '',
		};
		this.card_filter = '';        // '' | a Stage | 'Overdue'
		this.data = { subsidiaries: [], tasks: [] };
		this._request = 0;

		this.add_css();
		this.setup_page();
		this.bind_events();
		this.load_user_list();

		// The records pane loads the data on mount (through reload()).
		this.records = new crm_customization.BDTaskRecordsPane(this);
		this.records.render(this.$root.find('#btc-records-host'));
		this.set_card_filter('', { apply: false });
	}

	// ── Data ─────────────────────────────────────────────────────────────
	scope_args() {
		return {
			assigned_to: this.filters.view === 'assigned_to' ? (this.filters.user || '') : '',
			from_date: this.filters.from_date || '',
			to_date: this.filters.to_date || '',
			due_by: this.filters.due_by || '',
		};
	}

	reload() {
		const req = ++this._request;
		this.records.set_loading(true);
		return frappe.call({
			method: BTC_METHOD + 'get_bd_tasks',
			args: this.scope_args(),
		}).then((r) => {
			if (req !== this._request) return;
			this.data = (r && r.message) || { subsidiaries: [], tasks: [] };

			// "My Tasks" default: on the first load, open in Assigned To view
			// for the logged-in user if any task is assigned to them.
			if (!this._first_load_done) {
				this._first_load_done = true;
				const me = frappe.session.user;
				if (this.filters.view === 'all' && (this.data.tasks || []).some((t) => t.assigned_to === me)) {
					this.filters.view = 'assigned_to';
					this.filters.user = me;
					this.sync_view_ui();
					return this.reload();
				}
			}

			this.update_cards();
			this.records.set_loading(false);
			this.records.set_data(this.data);
		}, () => {
			if (req !== this._request) return;
			this.records.set_loading(false);
			this.records.set_data({ subsidiaries: [], tasks: [] }, __('Could not load BD Tasks.'));
		});
	}

	update_cards() {
		const tasks = this.data.tasks || [];
		const counts = { '': tasks.length, Overdue: 0 };
		crm_customization.BD_TASK_STAGES.forEach((s) => { counts[s] = 0; });
		tasks.forEach((t) => {
			if (t.stage && counts[t.stage] !== undefined) counts[t.stage]++;
			if (t.overdue) counts.Overdue++;
		});
		this.$root.find('.btc-card').each((_, el) => {
			const key = $(el).attr('data-key') || '';
			$(el).find('.btc-card-value').text(counts[key] || 0);
		});
	}

	// Card click: filter the tree by Stage (or Overdue). Clicking the active
	// card again, or Total, clears it.
	set_card_filter(key, opts) {
		opts = opts || {};
		this.card_filter = key || '';
		this.$root.find('.btc-card').removeClass('active-filter');
		this.$root.find(`.btc-card[data-key="${this.card_filter}"]`).addClass('active-filter');

		const $pill = this.$root.find('#btc-active-filter').empty();
		if (this.card_filter) {
			const label = this.card_filter === 'Overdue' ? __('Overdue') : __(this.card_filter);
			$pill.html(`
				<span class="btc-filter-pill">
					${__('Filtered')}: ${frappe.utils.escape_html(label)}
					<button type="button" id="btc-pill-dismiss" title="${__('Clear filter')}">&times;</button>
				</span>`);
		}
		if (opts.apply !== false) this.records.render_list();
	}

	load_user_list() {
		frappe.call({
			method: 'frappe.client.get_list',
			args: {
				doctype: 'User',
				filters: [['enabled', '=', 1], ['user_type', '=', 'System User']],
				fields: ['name', 'full_name'],
				order_by: 'full_name asc',
				limit_page_length: 0,
			},
		}).then((r) => {
			const users = (r && r.message) || [];
			const $sel = this.$root.find('#btc-user-select').empty();
			$sel.append($('<option>').val('').text(__('All Users')));
			users.forEach((u) => $sel.append($('<option>').val(u.name).text(u.full_name || u.name)));
			// The remembered user must be in the list, else fall back to the first one.
			if (!users.some((u) => u.name === this.filters.user)) {
				if (this.filters.view === 'assigned_to' && this.filters.user) {
					// Already showing this user's tasks, so keep them selectable.
					$sel.append($('<option>').val(this.filters.user).text(frappe.user.full_name(this.filters.user)));
				} else {
					this.filters.user = users.length ? users[0].name : '';
				}
			}
			this.sync_view_ui();
		});
	}

	/** Match the view buttons and the User Account dropdown to the filters. */
	sync_view_ui() {
		const $r = this.$root;
		$r.find('.btc-view-btn').removeClass('active')
			.filter(`[data-view="${this.filters.view}"]`).addClass('active');
		const $sel = $r.find('#btc-user-select');
		if ($sel.find('option[value=""]').length && $sel.find('option').length > 1) {
			$sel.val(this.filters.view === 'assigned_to' ? this.filters.user : '');
		}
	}

	// ── Markup ───────────────────────────────────────────────────────────
	setup_page() {
		const card = (key, label, sub, color) => `
			<div class="btc-card" data-key="${key}" style="--card-color:${color};">
				<div class="btc-card-accent"></div>
				<div class="btc-card-body">
					<div class="btc-card-label">${label}</div>
					<div class="btc-card-value">0</div>
					<div class="btc-card-subtext">${sub}</div>
				</div>
			</div>`;
		const P = crm_customization.BD_TASK_STAGE_PROGRESS;

		this.$root = $(`
			<div class="btc-wrapper">
				<div class="btc-navbar">
					<div class="btc-brand">
						<div class="btc-brand-title">${__('BD Task Center')}</div>
						<div class="btc-brand-sub">${__('Logged in as {0}', [frappe.utils.escape_html(frappe.session.user_fullname || frappe.session.user)])}</div>
					</div>
					<div class="btc-nav-groups">
						<div class="btc-nav-group">
							<div class="btc-nav-label">${__('Assignment View')}</div>
							<div class="btc-nav-content">
								<button type="button" class="btc-view-btn active" data-view="all">${__('All Tasks')}</button>
								<button type="button" class="btc-view-btn" data-view="assigned_to">${__('Assigned To')}</button>
							</div>
						</div>
						<div class="btc-nav-group">
							<div class="btc-nav-label">${__('User Account')}</div>
							<div class="btc-nav-content">
								<select class="btc-user-select" id="btc-user-select">
									<option value="">${__('Loading users...')}</option>
								</select>
							</div>
						</div>
					</div>
					<div class="btc-nav-right">
						<div class="btc-date-group">
							<div class="btc-nav-label" title="${__('Request Raised Date')}">${__('Requested From')}</div>
							<input type="date" class="btc-date-input" id="btc-from-date" />
						</div>
						<div class="btc-date-group">
							<div class="btc-nav-label" title="${__('Request Raised Date')}">${__('Requested To')}</div>
							<input type="date" class="btc-date-input" id="btc-to-date" />
						</div>
						<div class="btc-date-group">
							<div class="btc-nav-label" title="${__('Expected Completion Date')}">${__('Due By')}</div>
							<input type="date" class="btc-date-input" id="btc-due-by" />
						</div>
						<div class="btc-date-group">
							<div class="btc-nav-label" style="visibility:hidden;">&nbsp;</div>
							<button type="button" class="btc-btn-reset" id="btc-reset">${__('Reset')}</button>
						</div>
					</div>
				</div>

				<div class="btc-body">
					<div id="btc-active-filter"></div>
					<div class="btc-cards-grid">
						${card('', __('Total BD Tasks'), __('In the current view'), '#1e293b')}
						${card('Registration', __('Registration'), __('{0}% progress', [P['Registration']]), '#3b82f6')}
						${card('Prequalification', __('Prequalification'), __('{0}% progress', [P['Prequalification']]), '#f59e0b')}
						${card('PQ Project', __('PQ Project'), __('{0}% progress', [P['PQ Project']]), '#8b5cf6')}
						${card('RFQ Invitation', __('RFQ Invitation'), __('{0}% progress', [P['RFQ Invitation']]), '#10b981')}
						${card('Overdue', __('Overdue'), __('Past expected completion date'), '#ef4444')}
					</div>
					<div id="btc-records-host"></div>
				</div>
			</div>
		`);
		$(this.page.main).empty().append(this.$root);
	}

	bind_events() {
		const $r = this.$root;

		$r.on('click', '.btc-view-btn', (e) => {
			const view = $(e.currentTarget).attr('data-view');
			if (view === this.filters.view) return;
			this.filters.view = view;
			this.sync_view_ui();
			this.reload();
		});

		// "All Users" shows All Tasks; picking a user shows the tasks assigned to them.
		$r.on('change', '#btc-user-select', (e) => {
			const user = $(e.currentTarget).val();
			if (user) this.filters.user = user;
			this.filters.view = user ? 'assigned_to' : 'all';
			this.sync_view_ui();
			this.reload();
		});

		$r.on('change', '#btc-from-date, #btc-to-date, #btc-due-by', () => {
			this.filters.from_date = $r.find('#btc-from-date').val();
			this.filters.to_date = $r.find('#btc-to-date').val();
			this.filters.due_by = $r.find('#btc-due-by').val();
			this.reload();
		});

		$r.on('click', '#btc-reset', () => {
			$r.find('#btc-from-date, #btc-to-date, #btc-due-by').val('');
			this.filters.from_date = this.filters.to_date = this.filters.due_by = '';
			this.set_card_filter('', { apply: false });
			this.reload();
		});

		$r.on('click', '.btc-card', (e) => {
			let key = $(e.currentTarget).attr('data-key') || '';
			if (key && key === this.card_filter) key = '';
			this.set_card_filter(key);
		});

		$r.on('click', '#btc-pill-dismiss', () => this.set_card_filter(''));
	}

	add_css() {
		if (document.getElementById('btc-style')) return;
		$('head').append(`<style id="btc-style">
			body[data-route="bd-task-center"] .page-head { display: none !important; }
			body[data-route="bd-task-center"] .page-body,
			body[data-route="bd-task-center"] .layout-main,
			body[data-route="bd-task-center"] .layout-main-section-wrapper,
			body[data-route="bd-task-center"] .layout-main-section {
				max-width: none !important; width: 100% !important;
				margin: 0 !important; padding: 0 !important;
			}
			body[data-route="bd-task-center"] .layout-main-section > .page-form { display: none !important; }

			.btc-wrapper {
				width: 100%; box-sizing: border-box; background: #f1f5f9; min-height: 100vh;
				font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
			}
			.btc-navbar {
				background: #fff; border-bottom: 1px solid #e2e8f0; padding: 0 28px;
				display: flex; align-items: stretch; justify-content: space-between; flex-wrap: wrap;
				min-height: 60px; box-shadow: 0 1px 3px rgba(0,0,0,0.05);
				position: sticky; top: 0; z-index: 100;
			}
			.btc-brand { display: flex; flex-direction: column; justify-content: center; padding: 10px 0; min-width: 200px; }
			.btc-brand-title { font-size: 15px; font-weight: 800; color: #0f172a; line-height: 1.2; }
			.btc-brand-sub { font-size: 11px; color: #94a3b8; font-weight: 500; margin-top: 2px; }
			.btc-nav-groups { display: flex; align-items: center; gap: 36px; flex: 1; padding: 8px 32px; }
			.btc-nav-group, .btc-date-group { display: flex; flex-direction: column; gap: 4px; }
			.btc-nav-label {
				font-size: 9px; font-weight: 700; color: #94a3b8;
				letter-spacing: 0.8px; text-transform: uppercase; white-space: nowrap;
			}
			.btc-nav-content { display: flex; align-items: center; }
			.btc-view-btn {
				background: #f8fafc; border: 1px solid #e2e8f0; color: #64748b;
				font-size: 12px; font-weight: 600; padding: 6px 14px; cursor: pointer; white-space: nowrap;
			}
			.btc-view-btn:first-child { border-radius: 6px 0 0 6px; border-right: none; }
			.btc-view-btn:last-child { border-radius: 0 6px 6px 0; }
			.btc-view-btn.active { background: #2563eb; color: #fff; border-color: #2563eb; }
			.btc-view-btn:hover:not(.active) { background: #f1f5f9; color: #1e293b; }
			.btc-user-select, .btc-date-input {
				height: 32px; padding: 4px 8px; font-size: 12px; color: #1e293b; background: #fff;
				border: 1px solid #cbd5e1; border-radius: 6px; outline: none;
			}
			.btc-user-select { min-width: 170px; }
			.btc-date-input { width: 130px; }
			.btc-user-select:focus, .btc-date-input:focus { border-color: #2563eb; box-shadow: 0 0 0 3px rgba(37,99,235,0.1); }
			.btc-nav-right { display: flex; align-items: center; gap: 10px; padding: 8px 0 8px 20px; border-left: 1px solid #f1f5f9; }
			.btc-btn-reset {
				height: 32px; padding: 0 14px; background: #fff; border: 1px solid #cbd5e1; border-radius: 6px;
				color: #475569; font-size: 12px; font-weight: 600; cursor: pointer;
			}
			.btc-btn-reset:hover { background: #f1f5f9; color: #1e293b; }

			.btc-body { padding: 24px 28px 50px; }
			#btc-active-filter:not(:empty) { margin-bottom: 14px; }
			.btc-filter-pill {
				display: inline-flex; align-items: center; gap: 6px; background: #eff6ff;
				border: 1px solid #bfdbfe; border-radius: 20px; padding: 3px 10px 3px 8px;
				font-size: 11px; font-weight: 600; color: #2563eb;
			}
			.btc-filter-pill button { background: none; border: none; color: #93c5fd; cursor: pointer; font-size: 14px; line-height: 1; padding: 0; }
			.btc-filter-pill button:hover { color: #2563eb; }

			.btc-cards-grid { display: grid; grid-template-columns: repeat(6, 1fr); gap: 14px; margin-bottom: 28px; }
			@media (max-width: 1400px) { .btc-cards-grid { grid-template-columns: repeat(3, 1fr); } }
			@media (max-width: 768px) { .btc-cards-grid { grid-template-columns: repeat(2, 1fr); } }
			.btc-card {
				background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 10px 16px 10px 20px;
				position: relative; overflow: hidden; box-shadow: 0 1px 3px rgba(0,0,0,0.04); cursor: pointer;
				transition: transform 0.15s ease, box-shadow 0.15s ease, border-color 0.15s ease;
			}
			.btc-card:hover { transform: translateY(-2px); box-shadow: 0 6px 18px rgba(0,0,0,0.08); }
			.btc-card.active-filter { border-color: var(--card-color); box-shadow: 0 0 0 2px rgba(37,99,235,0.12), 0 4px 12px rgba(0,0,0,0.06); }
			.btc-card-accent { position: absolute; top: 0; left: 0; bottom: 0; width: 5px; background: var(--card-color); }
			.btc-card-body { padding-left: 8px; }
			.btc-card-label { font-size: 10px; font-weight: 700; color: #64748b; letter-spacing: 0.6px; text-transform: uppercase; margin-bottom: 4px; }
			.btc-card-value { font-size: 22px; font-weight: 800; color: #0f172a; line-height: 1; margin-bottom: 3px; }
			.btc-card:hover .btc-card-value { color: var(--card-color); }
			.btc-card-subtext { font-size: 11px; color: #94a3b8; }

			/* Tree */
			.btc-split > .sc-split-left { flex: 0 0 25%; max-width: 25%; top: 70px; overflow: visible; }
			.btc-status-filter { display: flex; }
			.btc-status-select {
				width: 100%; height: 28px; font-size: 12px; padding: 4px 9px; border-radius: 6px;
				border: 1px solid #d1d5db; outline: none; color: #374151; background: #fff; cursor: pointer;
			}
			.btc-node { margin-bottom: 2px; }
			.btc-node-item { position: relative; padding-left: 26px !important; }
			.btc-expander {
				position: absolute; left: 5px; top: 8px; width: 16px; height: 16px; line-height: 15px;
				text-align: center; font-size: 10px; color: #64748b; border-radius: 4px; user-select: none;
			}
			.btc-node-item:hover .btc-expander { background: #e2e8f0; color: #1f2937; }
			.btc-node.expanded > .btc-node-item { background: #f1f5f9; }
			.btc-count {
				margin-left: auto; flex-shrink: 0; font-size: 10px; font-weight: 600; color: #475569;
				background: #f1f5f9; border: 1px solid #e2e8f0; padding: 0 6px; border-radius: 999px;
				line-height: 16px; white-space: nowrap;
			}
			.btc-children { display: none; margin: 0 0 4px 14px; padding: 2px 0; }
			.btc-node.expanded > .btc-children { display: block; }
			.btc-client-node > .btc-node-item .sc-list-item-name { font-weight: 600; color: #334155; }
			.btc-tasks {
				background: #f8fafc; border-left: 2px solid #dbeafe;
				margin-left: 4px; border-radius: 0 6px 6px 0;
			}
			.sc-list-item.btc-task-card { display: flex; align-items: center; gap: 8px; padding-left: 12px !important; padding-right: 8px !important; }
			.btc-task-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; }
			.btc-task-serial { font-size: 9.5px; font-weight: 700; color: #2563eb; letter-spacing: 0.2px; }
			.btc-task-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12.5px; font-weight: 600; color: #1f2937; }
			.btc-task-status {
				flex-shrink: 0; max-width: 78px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
				font-size: 9.5px; font-weight: 600; color: #475569; background: #f1f5f9;
				border: 1px solid #e2e8f0; border-radius: 4px; padding: 0 5px; line-height: 15px;
			}
			.btc-task-progress {
				flex-shrink: 0; width: 40px; text-align: center; font-size: 10.5px; font-weight: 700;
				color: #2563eb; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 999px; line-height: 16px;
			}
			.btc-task-progress.p-100 { color: #047857; background: #ecfdf5; border-color: #a7f3d0; }
			.btc-task-progress.p-0 { color: #94a3b8; background: #f8fafc; border-color: #e2e8f0; }
			.btc-task-due { flex-shrink: 0; min-width: 60px; text-align: right; font-size: 10px; font-weight: 600; color: #64748b; white-space: nowrap; }
			.btc-task-due.soon { color: #16a34a; }
			.btc-task-due.today { color: #d97706; }
			.btc-task-due.overdue { color: #dc2626; }
			.btc-empty { font-size: 11px; color: #94a3b8; padding: 6px 12px; font-style: italic; }

			/* Right pane */
			.btc-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
			.btc-title { font-size: 15px; font-weight: 700; color: #1f2937; min-width: 0; }
			.btc-title-tag {
				font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.6px; color: #2563eb;
				background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 4px; padding: 1px 6px; margin-right: 8px; vertical-align: middle;
			}
			.btc-title-sub { font-size: 12px; font-weight: 500; color: #64748b; margin-left: 8px; }
			.btc-actions { display: flex; gap: 8px; flex-shrink: 0; }
			.btc-placeholder {
				text-align: center; color: #9ca3af; font-style: italic; font-size: 13px; padding: 60px 20px;
				background: #fff; border: 1px dashed #e2e8f0; border-radius: 8px;
			}
			.btc-ctx-cards { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 14px; }
			@media (max-width: 1100px) { .btc-ctx-cards { grid-template-columns: repeat(2, 1fr); } }
			.btc-ctx-card {
				background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 14px 10px 18px;
				position: relative; overflow: hidden; display: flex; flex-direction: column; gap: 3px; min-width: 0;
			}
			.btc-ctx-card::before { content: ""; position: absolute; top: 0; left: 0; bottom: 0; width: 4px; background: var(--ctx-color); }
			.btc-ctx-label { font-size: 9px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.7px; color: #94a3b8; white-space: nowrap; }
			.btc-ctx-value { font-size: 12px; font-weight: 600; color: #1e293b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
			.btc-ctx-value.is-empty { color: #cbd5e1; font-weight: 400; font-style: italic; }
			.btc-ctx-card.is-link { cursor: pointer; }
			.btc-ctx-card.is-link:hover { border-color: var(--ctx-color); }
			.btc-ctx-card.is-link:hover .btc-ctx-value { color: var(--ctx-color); }

			.btc-stage-track { background: #fff; border: 1px solid #e2e6ea; border-radius: 8px; padding: 14px 18px; margin-bottom: 16px; }
			.btc-stage-head { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 10px; }
			.btc-stage-head h3 { font-size: 13px; font-weight: 700; color: #374151; margin: 0; }
			.btc-stage-pct { font-size: 18px; font-weight: 800; color: #2563eb; }
			.btc-stage-bar { height: 6px; background: #e2e8f0; border-radius: 999px; overflow: hidden; margin-bottom: 10px; }
			.btc-stage-bar > span { display: block; height: 100%; background: #2563eb; border-radius: 999px; transition: width 0.2s ease; }
			.btc-stage-steps { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
			.btc-stage-step { font-size: 11px; color: #94a3b8; font-weight: 600; }
			.btc-stage-step small { display: block; font-weight: 500; }
			.btc-stage-step.done { color: #2563eb; }
			.btc-stage-step.current { color: #0f172a; }

			.btc-form-card { background: #fff; border: 1px solid #e2e6ea; border-radius: 8px; padding: 8px 18px 16px; }
			.btc-form-card .form-section .section-head { font-size: 13px; font-weight: 700; color: #374151; }
			.btc-form-card .control-label { font-size: 12px !important; font-weight: 600 !important; color: #374151 !important; }

			[data-theme="dark"] .btc-wrapper { background: #171c26; }
			[data-theme="dark"] .btc-navbar, [data-theme="dark"] .btc-card, [data-theme="dark"] .btc-ctx-card,
			[data-theme="dark"] .btc-stage-track, [data-theme="dark"] .btc-form-card, [data-theme="dark"] .btc-placeholder {
				background: #1e2533; border-color: #2d3748;
			}
			[data-theme="dark"] .btc-brand-title, [data-theme="dark"] .btc-card-value, [data-theme="dark"] .btc-title,
			[data-theme="dark"] .btc-ctx-value, [data-theme="dark"] .btc-task-name, [data-theme="dark"] .btc-stage-head h3 { color: #e2e8f0; }
			[data-theme="dark"] .btc-tasks { background: #1a2030; }
		</style>`);
	}
};

// ─────────────────────────────────────────────────────────────────────────
//  Records pane: tree on the left, BD Task form on the right
// ─────────────────────────────────────────────────────────────────────────
crm_customization.BDTaskRecordsPane = class extends crm_customization.BDCCListPane {
	constructor(center) {
		super();
		this.center = center;
		this.$panel = null;
		this.controller = { prefill_form_context() {} };

		this._subs = [];
		this._tasks = [];
		this._load_error = '';
		this._is_loading = false;
		this._status_filter = '';
		this._open_subs = {};
		this._open_clients = {};

		this._record = null;      // the loaded BD Task (server payload)
		this._fg = null;          // FieldGroup for the form
		this._controls = {};
		this._saved_doc = '';     // Serial Number of the loaded task
		this._load_seq = 0;

		this._list_data = [];
		this._list_query = '';
		this._active_list_item = '';
		this._list_request = 0;
		this._applied_scope = null;
		this._loading = false;
		this._silent = 0;
		this._dirty = false;
		this._baseline = null;
		this._user_edited = false;
	}

	// ── BDCCListPane hooks ───────────────────────────────────────────────
	list_prefix() { return 'btc'; }
	list_title() { return __('Subsidiary Companies'); }
	list_search_hint() { return __('Search BD task, client or company'); }
	list_empty_message() { return __('No BD Tasks found.'); }
	load_list() { this.center.reload(); }
	load_list_record(serial) { this.load_record(serial); }
	new_list_record() {}

	render($host) {
		crm_customization.ensure_base_section_styles();
		this.$panel = $host;
		$host.html(`
			<div class="sc-split btc-split">
				${this.list_pane_html()}
				<section class="sc-split-right">
					<div class="btc-toolbar">
						<div class="btc-title" id="btc-record-title">${__('No BD Task selected')}</div>
						<div class="btc-actions">
							<button type="button" class="sc-btn sc-btn-outline" id="btc-open-parent">${__('Open Subsidiary Company')}</button>
							<button type="button" class="sc-btn sc-btn-primary" id="btc-save">${__('Save')}</button>
						</div>
					</div>
					<div id="btc-context-cards"></div>
					<div id="btc-stage-track"></div>
					<div id="btc-record-form">
						<div class="btc-placeholder">${__('Select a BD Task on the left to view it here.')}</div>
					</div>
				</section>
			</div>
		`);
		this.$panel.find('#btc-open-parent, #btc-save').prop('disabled', true);

		this.bind_user_edit_signal();
		this.$panel.on('click', '#btc-open-parent', () => {
			if (this._record) frappe.set_route('Form', 'Subsidairy Company', this._record.subsidiary_company);
		});
		this.$panel.on('click', '#btc-save', () => this.save_record());

		this.mount_list_pane();
		this.insert_status_filter();
	}

	insert_status_filter() {
		const $head = this.$panel.find('.sc-list-head');
		const $sel = $('<select class="btc-status-select" id="btc-status-filter"></select>');
		$sel.append($('<option>').val('').text(__('All Statuses')));
		$sel.append($('<option>').val('__none__').text(__('No Status')));
		crm_customization.BD_TASK_STATUSES.forEach((s) => $sel.append($('<option>').val(s).text(__(s))));
		$('<div class="btc-status-filter"></div>').append($sel).insertAfter($head.find('.sc-list-tools'));
		$sel.on('change', () => {
			this._status_filter = $sel.val() || '';
			this.render_list();
		});
	}

	// ── Data ─────────────────────────────────────────────────────────────
	set_loading(on) {
		this._is_loading = !!on;
		this.$panel && this.$panel.find('#btc-list-refresh').toggleClass('sc-spinning', !!on);
		if (on && !this._tasks.length) this.render_list();
	}

	set_data(data, error) {
		this._subs = data.subsidiaries || [];
		this._tasks = data.tasks || [];
		this._load_error = error || '';
		this.render_list();
		this.set_active_list_item(this._saved_doc);
	}

	_filters_active() {
		return !!(this.center.card_filter || this._status_filter || (this._list_query || '').trim());
	}

	_visible_tasks() {
		const card = this.center.card_filter;
		const status = this._status_filter;
		const q = (this._list_query || '').trim().toLowerCase();
		const sub_label = {};
		this._subs.forEach((s) => { sub_label[s.name] = [s.subsidairy_company, s.company_abb].join(' '); });

		return this._tasks.filter((t) => {
			if (card === 'Overdue' && !t.overdue) return false;
			if (card && card !== 'Overdue' && t.stage !== card) return false;
			if (status === '__none__' && t.status) return false;
			if (status && status !== '__none__' && t.status !== status) return false;
			if (q) {
				const hay = [t.serial_number, t.bd_task, t.client, t.client_name, t.status, t.stage,
					t.assigned_to, t.parent, sub_label[t.parent]].join(' ').toLowerCase();
				if (!hay.includes(q)) return false;
			}
			return true;
		});
	}

	// ── Tree ─────────────────────────────────────────────────────────────
	render_list() {
		const $body = this.$panel && this.$panel.find('#btc-list-body');
		if (!$body || !$body.length) return;
		const esc = (v) => frappe.utils.escape_html(v == null ? '' : String(v));

		if (this._load_error) {
			$body.html(`<div class="sc-list-empty">${esc(this._load_error)}</div>`);
			return;
		}
		if (this._is_loading && !this._tasks.length && !this._subs.length) {
			$body.html(`<div class="sc-list-empty">${__('Loading...')}</div>`);
			return;
		}

		const filtering = this._filters_active();
		const tasks = this._visible_tasks();

		// Subsidiary -> client -> tasks, keeping the server order of tasks.
		const by_sub = {};
		tasks.forEach((t) => {
			const sub = (by_sub[t.parent] = by_sub[t.parent] || { count: 0, clients: {} });
			const key = t.client || '';
			const c = (sub.clients[key] = sub.clients[key] || { name: t.client_name || t.client || '', tasks: [] });
			c.tasks.push(t);
			sub.count++;
		});

		// Without filters every subsidiary is listed (like Projects with
		// "0 Tasks"); with filters only those that have a match.
		const subs = this._subs.filter((s) => !filtering || by_sub[s.name]);
		this.$panel.find('#btc-list-count').text(subs.length);

		if (!subs.length) {
			$body.html(`<div class="sc-list-empty">${esc(filtering ? __('No BD Task matches the filters.') : this.list_empty_message())}</div>`);
			return;
		}

		const count_label = (n) => (n === 1 ? __('1 Task') : __('{0} Tasks', [n]));

		$body.html(subs.map((s) => {
			const group = by_sub[s.name] || { count: 0, clients: {} };
			const open = filtering ? group.count > 0 : !!this._open_subs[s.name];
			const clients = Object.keys(group.clients)
				.map((k) => Object.assign({ key: k }, group.clients[k]))
				.sort((a, b) => (a.name || '').localeCompare(b.name || ''));

			const clients_html = clients.length ? clients.map((c) => {
				const ckey = `${s.name}||${c.key}`;
				const c_open = filtering || !!this._open_clients[ckey];
				return `
					<div class="btc-node btc-client-node${c_open ? ' expanded' : ''}" data-client-key="${esc(ckey)}">
						<button type="button" class="sc-list-item btc-node-item" title="${esc(c.name || __('No Client'))}">
							<span class="btc-expander">${c_open ? '&#9662;' : '&#9656;'}</span>
							<span class="sc-list-item-title">
								<span class="sc-list-item-name">${esc(c.name || __('No Client'))}</span>
								<span class="btc-count">${esc(count_label(c.tasks.length))}</span>
							</span>
						</button>
						<div class="btc-children btc-tasks">${c.tasks.map((t) => this._task_card_html(t)).join('')}</div>
					</div>`;
			}).join('') : `<div class="btc-empty">${__('No BD Tasks for this company.')}</div>`;

			return `
				<div class="btc-node btc-sub-node${open ? ' expanded' : ''}" data-sub="${esc(s.name)}">
					<button type="button" class="sc-list-item btc-node-item" title="${esc(s.name)}">
						<span class="btc-expander">${open ? '&#9662;' : '&#9656;'}</span>
						<span class="sc-list-item-title">
							<span class="sc-list-item-name">${esc(s.subsidairy_company || s.name)}</span>
							${s.company_abb ? `<span class="sc-list-item-badge">${esc(s.company_abb)}</span>` : ''}
							<span class="btc-count">${esc(count_label(group.count))}</span>
						</span>
						<span class="sc-list-item-meta">${esc(clients.length === 1 ? __('1 Client') : __('{0} Clients', [clients.length]))}</span>
					</button>
					<div class="btc-children">${clients_html}</div>
				</div>`;
		}).join(''));

		$body.find('.btc-sub-node > .btc-node-item').on('click', (e) => {
			const $node = $(e.currentTarget).closest('.btc-sub-node');
			const name = $node.attr('data-sub');
			this._open_subs[name] = !$node.hasClass('expanded');
			this._toggle_node($node);
		});
		$body.find('.btc-client-node > .btc-node-item').on('click', (e) => {
			e.stopPropagation();
			const $node = $(e.currentTarget).closest('.btc-client-node');
			const key = $node.attr('data-client-key');
			this._open_clients[key] = !$node.hasClass('expanded');
			this._toggle_node($node);
		});
		$body.find('.btc-task-card').on('click', (e) => {
			e.stopPropagation();
			const serial = $(e.currentTarget).attr('data-name');
			if (serial) this.select_from_list(serial);
		});
	}

	_toggle_node($node) {
		const open = !$node.hasClass('expanded');
		$node.toggleClass('expanded', open);
		$node.children('.btc-node-item').find('.btc-expander').first().html(open ? '&#9662;' : '&#9656;');
	}

	_task_card_html(t) {
		const esc = (v) => frappe.utils.escape_html(v == null ? '' : String(v));
		const active = t.serial_number && t.serial_number === this._active_list_item ? ' active' : '';
		const p = t.progress || 0;
		const due = this._due_info(t);
		return `
			<button type="button" class="sc-list-item btc-task-card${active}" data-name="${esc(t.serial_number)}"
				title="${esc([t.serial_number, t.bd_task, t.stage].filter(Boolean).join(' · '))}">
				<span class="btc-task-main">
					<span class="btc-task-serial">${esc(t.serial_number)}</span>
					<span class="btc-task-name">${esc(t.bd_task || t.category || __('Untitled BD Task'))}</span>
				</span>
				${t.status ? `<span class="btc-task-status" title="${esc(t.status)}">${esc(__(t.status))}</span>` : ''}
				<span class="btc-task-progress p-${p}" title="${esc(t.stage ? __('Stage: {0}', [__(t.stage)]) : __('No stage set'))}">${p}%</span>
				<span class="btc-task-due ${due.cls}" title="${esc(due.title)}">${esc(due.label)}</span>
			</button>`;
	}

	// Due label from Expected Completion Date. Closed tasks show no countdown.
	_due_info(t) {
		const v = t.expected_completion_date;
		if (!v || crm_customization.BD_TASK_CLOSED_STATUSES.includes(t.status)) return { label: '', cls: '', title: '' };
		const diff = frappe.datetime.get_diff(v, frappe.datetime.get_today());
		const date_txt = frappe.datetime.str_to_user(v);
		if (diff < 0) return { label: __('{0}d overdue', [-diff]), cls: 'overdue', title: __('Expected {0}, {1} days overdue', [date_txt, -diff]) };
		if (diff === 0) return { label: __('Due today'), cls: 'today', title: __('Expected today ({0})', [date_txt]) };
		return { label: __('Due in {0}d', [diff]), cls: diff <= 3 ? 'soon' : '', title: __('Expected {0}', [date_txt]) };
	}

	// ── Right pane ───────────────────────────────────────────────────────
	load_record(serial) {
		const seq = ++this._load_seq;
		this._loading = true;
		frappe.call({
			method: BTC_METHOD + 'get_bd_task',
			args: { serial_number: serial },
		}).then((r) => {
			if (seq !== this._load_seq) return;
			if (!r || !r.message) { this._loading = false; return; }
			this.show_record(r.message);
		}, () => {
			this._loading = false;
		});
	}

	show_record(rec) {
		this._loading = true;
		this._record = rec;
		this._saved_doc = rec.serial_number;
		this.set_active_list_item(rec.serial_number);

		const esc = (v) => frappe.utils.escape_html(v == null ? '' : String(v));
		this.$panel.find('#btc-record-title').html(
			`<span class="btc-title-tag">${__('BD Task')}</span>${esc(rec.serial_number)}` +
			(rec.bd_task ? `<span class="btc-title-sub">${esc(rec.bd_task)}</span>` : '')
		);
		this.$panel.find('#btc-open-parent').prop('disabled', false);
		this.$panel.find('#btc-save').prop('disabled', !rec.can_write).toggle(!!rec.can_write);

		this.render_context_cards(rec);
		this.render_stage_track(rec.stage);
		this.build_form(rec);

		this._loading = false;
		this.capture_dirty_baseline(250);
	}

	render_context_cards(rec) {
		const esc = (v) => frappe.utils.escape_html(v == null ? '' : String(v));
		const cards = [
			{ label: __('Subsidiary Company'), value: rec.subsidiary_company, text: rec.subsidiary_label, doctype: 'Subsidairy Company', color: '#f59e0b' },
			{ label: __('Customer'), value: rec.client, text: rec.client_name, doctype: 'Customer', color: '#0ea5e9' },
			{ label: __('Business Request'), value: rec.bd_task_reference, doctype: 'Business Request', color: '#6366f1' },
			{ label: __('Assigned To'), value: rec.assigned_to, doctype: 'User', color: '#10b981',
				text: rec.assigned_to ? frappe.user.full_name(rec.assigned_to) : '' },
		];
		const $host = this.$panel.find('#btc-context-cards');
		$host.html(`<div class="btc-ctx-cards">${cards.map((c) => `
			<div class="btc-ctx-card${c.value ? ' is-link' : ''}" style="--ctx-color:${c.color};"
				data-doctype="${esc(c.doctype)}" data-name="${esc(c.value)}" title="${esc(c.value || '')}">
				<div class="btc-ctx-label">${esc(c.label)}</div>
				<div class="btc-ctx-value${c.value ? '' : ' is-empty'}">${esc(c.value ? (c.text || c.value) : __('Not set'))}</div>
			</div>`).join('')}</div>`);
		$host.find('.btc-ctx-card.is-link').on('click', (e) => {
			const $c = $(e.currentTarget);
			frappe.set_route('Form', $c.attr('data-doctype'), $c.attr('data-name'));
		});
	}

	render_stage_track(stage) {
		const stages = crm_customization.BD_TASK_STAGES;
		const P = crm_customization.BD_TASK_STAGE_PROGRESS;
		const pct = crm_customization.bd_task_progress(stage);
		const at = stages.indexOf(stage);
		this.$panel.find('#btc-stage-track').html(`
			<div class="btc-stage-track">
				<div class="btc-stage-head">
					<h3>${__('Progress')}${stage ? '' : ` <small class="text-muted">(${__('no stage set')})</small>`}</h3>
					<span class="btc-stage-pct">${pct}%</span>
				</div>
				<div class="btc-stage-bar"><span style="width:${pct}%"></span></div>
				<div class="btc-stage-steps">
					${stages.map((s, i) => `
						<div class="btc-stage-step${i < at ? ' done' : ''}${i === at ? ' current done' : ''}">
							${i <= at ? '&#10003; ' : ''}${__(s)}<small>${P[s]}%</small>
						</div>`).join('')}
				</div>
			</div>`);
	}

	build_form(rec) {
		const $host = this.$panel.find('#btc-record-form').empty();
		const $card = $('<div class="btc-form-card"></div>').appendTo($host);
		const dfs = crm_customization.bd_task_field_dfs(!rec.can_write);

		this._fg = new frappe.ui.FieldGroup({ fields: dfs, body: $card });
		this._fg.make();
		this._controls = this._fg.fields_dict;

		const values = {};
		// Frappe gives section and column breaks a fieldname too, but they hold no value.
		dfs.filter((df) => !df.fieldtype.endsWith('Break')).forEach((df) => { if (df.fieldname) values[df.fieldname] = rec[df.fieldname] == null ? '' : rec[df.fieldname]; });
		delete values.follow_ups;
		this.with_silent_changes(() => this._fg.set_values(values), 400);
		crm_customization.bd_task_set_follow_ups(this._fg.fields_dict.follow_ups, rec.follow_ups);

		// Stage drives the progress strip, so redraw it while editing.
		this._fg.fields_dict.stage.df.onchange = () => this.render_stage_track(this._fg.get_value('stage'));

		this._fg.fields_dict.bd_task_reference.df.onchange = () => {
			if (this._loading || this._silent) return;
			const ref = this._fg.get_value('bd_task_reference');
			if (!ref || (ref === rec.bd_task_reference && this._fg.get_value('request_raised_date'))) return;
			crm_customization.bd_task_fetch_request_date(
				ref,
				(date) => this._fg.set_value('request_raised_date', date),
				() => this._fg && this._fg.get_value('bd_task_reference') === ref,
			);
		};
	}

	// Fields whose value differs from the loaded task.
	changed_values() {
		const out = {};
		if (!this._fg || !this._record) return out;
		const norm = (v) => (v === null || v === undefined ? '' : String(v));
		// fields_dict also holds the Section Break objects, which have no
		// get_value, so walk the task's real fields only.
		crm_customization.bd_task_field_dfs().forEach((df) => {
			const fn = df.fieldname;
			if (!fn || fn === 'serial_number') return;
			const ctrl = this._fg.fields_dict[fn];
			if (!ctrl || typeof ctrl.get_value !== 'function' || ctrl.df.read_only) return;
			if (fn === 'follow_ups') {
				const dumped = crm_customization.bd_task_follow_ups_dump(ctrl.get_value());
				if (dumped !== norm(this._record[fn])) out[fn] = dumped;
				return;
			}
			const v = ctrl.get_value();
			if (norm(v) !== norm(this._record[fn])) out[fn] = v == null ? '' : v;
		});
		return out;
	}

	save_record() {
		if (!this._record) {
			frappe.msgprint({ message: __('Select a BD Task first.'), indicator: 'orange' });
			return;
		}
		const changes = this.changed_values();
		if (!Object.keys(changes).length) {
			frappe.show_alert({ message: __('No changes to save.'), indicator: 'blue' });
			this._dirty = false;
			return;
		}
		const $btn = this.$panel.find('#btc-save').prop('disabled', true);
		frappe.call({
			method: BTC_METHOD + 'save_bd_task',
			args: { serial_number: this._record.serial_number, changes },
			freeze: true,
			freeze_message: __('Saving...'),
		}).then((r) => {
			$btn.prop('disabled', false);
			if (!r || !r.message) return;
			this._dirty = false;
			this.show_record(r.message);
			frappe.show_alert({ message: __('Saved {0}', [r.message.serial_number]), indicator: 'green' });
			// Refresh the tree and cards: status, stage or client may have moved.
			this.center.reload();
		}, () => {
			$btn.prop('disabled', false);
		});
	}
};
