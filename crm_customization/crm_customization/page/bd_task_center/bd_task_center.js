// Copyright (c) 2026, Finbyz and contributors
// For license information, please see license.txt
//
// BD Task Center: every BD task, new and old, to look at. Nothing is changed here.
//
//   Top:   filters and totals
//   Left:  Subsidiary Company > Client > GBS > task tree
//   Right: the selected task (bd_task_details.js)

{% include "crm_customization/crm_customization/page/bd_control_center/bd_cc_sections/theme_toggle.js" %}
{% include "crm_customization/crm_customization/page/bd_control_center/bd_cc_sections/bd_dashboard_ui.js" %}
{% include "crm_customization/crm_customization/page/bd_control_center/bd_cc_sections/bd_task_details.js" %}

frappe.provide('crm_customization');

const BTC_METHOD = 'crm_customization.crm_customization.page.bd_task_center.bd_task_center.';
const BTC_NONE = '__none__';

frappe.pages['bd-task-center'] = frappe.pages['bd-task-center'] || {};
frappe.pages['bd-task-center'].on_page_load = function (wrapper) {
	const page = frappe.ui.make_app_page({ parent: wrapper, title: __('BD Task Center'), single_column: true });
	wrapper.bd_task_center = new crm_customization.BDTaskCenter(page);
};

crm_customization.BDTaskCenter = class {
	constructor(page) {
		this.page = page;
		this.tasks = [];
		this.group = '';          // the number at the top that was clicked
		this.open_nodes = new Set();
		this.selected = '';

		// Numbers at the top. A sub-task is given-out work, so only its own number counts it.
		const stage = (name) => (t) => t.kind !== 'Sub' && t.stage === name;
		this.GROUPS = {
			'': (t) => t.kind !== 'Sub',
			'Registration': stage('Registration'),
			'Prequalification': stage('Prequalification'),
			'PQ Project': stage('PQ Project'),
			'RFQ Invitation': stage('RFQ Invitation'),
			none: stage(''),
			open: (t) => t.kind !== 'Sub' && t.outcome === 'open',
			overdue: (t) => t.kind !== 'Sub' && t.overdue,
			won: (t) => t.outcome === 'won',
			lost: (t) => t.outcome === 'lost',
			sub: (t) => t.kind === 'Sub',
		};

		crm_customization.add_bd_dashboard_styles();
		this.render();
		this.filter_bar = new crm_customization.BDDashboardFilters(this.$root.find('.bdu-filters'), () => this.show());
		this.details = new crm_customization.BDTaskDetails(this.$root.find('.btc-detail'), (id) => this.select(id));
		this.bind_events();
		this.load();
	}

	load() {
		this.$root.find('.bdu-body').css('opacity', 0.6);
		return frappe.call({ method: BTC_METHOD + 'get_bd_tasks' }).then((r) => {
			this.tasks = r.message.tasks;
			this.$root.find('.bdu-message').text(r.message.message).toggle(!!r.message.message);
			this.fill_filters();
			if (!this.is_loaded) this.start_with_my_tasks();
			this.is_loaded = true;
			this.show();
			if (this.selected) this.select(this.selected);
		}).always(() => this.$root.find('.bdu-body').css('opacity', ''));
	}

	// Filters

	value(id) { return this.$root.find(`#btc-${id}`).val() || ''; }

	fill_filters() {
		const options = (id, entries, extra) => {
			const $select = this.$root.find(`#btc-${id}`);
			const current = $select.val();
			$select.find('option:not(:first)').remove();
			[...new Map(entries.filter(([value]) => value))]
				.sort((a, b) => a[1].localeCompare(b[1]))
				.concat(extra || [])
				.forEach(([value, label]) => $select.append($('<option>').val(value).text(label)));
			$select.val(current);
			if ($select.val() === null) $select.val('');
		};
		options('owner', this.tasks.map((t) => [t.owner, t.owner_name]), [[BTC_NONE, __('Not assigned')]]);
		options('subsidiary', this.tasks.map((t) => [t.subsidiary, t.subsidiary_name]));
		options('client', this.tasks.map((t) => [t.client, t.client_name]));
		options('status', this.tasks.map((t) => [t.status, __(t.status)]), [[BTC_NONE, __('No status')]]);
	}

	/** People with work of their own see that first. */
	start_with_my_tasks() {
		if (this.tasks.some((t) => t.owner === frappe.session.user)) {
			this.$root.find('#btc-owner').val(frappe.session.user);
		}
	}

	/** The tasks for the filter bar, without the number that was clicked. */
	filtered() {
		const is = (id, field) => {
			const wanted = this.value(id);
			return (t) => !wanted || (t[field] || BTC_NONE) === wanted;
		};
		const [from, to, due] = ['from', 'to', 'due'].map((id) => this.value(id));
		const query = this.value('search').trim().toLowerCase();
		const checks = [
			is('owner', 'owner'), is('subsidiary', 'subsidiary'), is('client', 'client'), is('status', 'status'), is('source', 'kind'),
			(t) => !from || (t.requested_on && t.requested_on >= from),
			(t) => !to || (t.requested_on && t.requested_on <= to),
			(t) => !due || (t.due_on && t.due_on <= due),
			(t) => !query || [t.id, t.title, t.subsidiary_name, t.client_name, t.gbs, t.status, t.stage, t.owner_name]
				.join(' ').toLowerCase().includes(query),
		];
		return this.tasks.filter((t) => checks.every((check) => check(t)));
	}

	// Drawing

	show() {
		const tasks = this.filtered();
		this.show_numbers(tasks);
		this.show_tree(tasks);
		this.filter_bar.show_state();
	}

	show_numbers(tasks) {
		Object.entries(this.GROUPS).forEach(([key, matches]) => {
			const rows = tasks.filter(matches);
			const $box = this.$root.find('[data-group]').filter((_, el) => el.dataset.group === key);
			$box.find('.bdu-kpi-value').text(rows.length);
			$box.find('.bdu-kpi-sub').text(__('{0} successful, {1} open', [
				rows.filter((t) => t.outcome === 'won').length, rows.filter((t) => t.outcome === 'open').length,
			]));
			$box.toggleClass('is-selected', key === this.group && !!key).toggleClass('is-zero', !rows.length);
		});
	}

	show_tree(tasks) {
		const shown = tasks.filter(this.GROUPS[this.group]);
		// A sub-task sits under its stage. Alone it stays in the tree, for a helper who has only that.
		const ids = new Set(shown.map((t) => t.id));
		const subs = tasks.filter((t) => t.kind === 'Sub' && (this.group === 'sub' || ids.has(t.parent) || (!this.group && !ids.has(t.parent))));
		const children = {};
		const items = shown.filter((t) => t.kind !== 'Sub');
		subs.forEach((t) => {
			if (ids.has(t.parent)) (children[t.parent] = children[t.parent] || []).push(t);
			else items.push(t);
		});

		const groups = (list, id, label) => {
			const map = new Map();
			list.forEach((t) => {
				if (!map.has(t[id])) map.set(t[id], { name: t[label] || t[id], tasks: [] });
				map.get(t[id]).tasks.push(t);
			});
			return [...map.entries()].sort((a, b) => (a[1].name || '').localeCompare(b[1].name || ''));
		};
		const task_list = (list) => list.map((t) =>
			this.task_html(t) + (children[t.id] || []).map((sub) => this.task_html(sub, true)).join('')).join('');
		// Few results are shown open, so nobody has to click through the tree to see them.
		this.open_all = items.length <= 25;

		const html = groups(items, 'subsidiary', 'subsidiary_name').map(([sub, s]) => this.node_html(sub, s, groups(s.tasks, 'client', 'client_name')
			.map(([client, c]) => this.node_html(`${sub}|${client}`, { ...c, name: c.name || __('No client') }, groups(c.tasks, 'gbs', 'gbs')
				// Registrations, and old tasks without a package, sit directly under the client.
				.map(([gbs, g]) => (gbs ? this.node_html(`${sub}|${client}|${gbs}`, g, task_list(g.tasks)) : task_list(g.tasks)))
				.join(''))).join(''))).join('');

		this.$root.find('.btc-tree').html(html || `<div class="bdu-empty">${__('No BD tasks for these filters.')}</div>`);
		this.$root.find('.btc-side-title span').text(items.length === 1 ? __('1 task') : __('{0} tasks', [items.length]));
		this.keep_selection_in([...shown, ...subs]);
	}

	node_html(key, group, children) {
		const esc = frappe.utils.escape_html;
		const stages = group.tasks.filter((t) => t.kind !== 'Sub');
		const won = stages.filter((t) => t.outcome === 'won').length;
		const count = stages.length ? __('{0} of {1} successful', [won, stages.length]) : __('Sub-tasks');
		return `
			<details class="btc-node" data-key="${esc(key)}" ${this.open_all || this.open_nodes.has(key) ? 'open' : ''}>
				<summary title="${esc(group.name)}">
					<span class="btc-node-name">${esc(group.name)}</span><span class="btc-node-count">${count}</span>
				</summary>
				<div class="btc-children">${children}</div>
			</details>`;
	}

	task_html(t, is_child) {
		const esc = frappe.utils.escape_html;
		const { pill, stage_color } = crm_customization.BDTaskDetails;
		return `
			<button type="button" class="btc-task ${is_child ? 'is-sub' : ''}" data-id="${esc(t.id)}" style="--dot:${stage_color(t.stage)}" title="${esc(t.title)}">
				<i></i>
				<span class="btc-task-name">${t.number > 1 ? `#${t.number} ` : ''}${esc(t.title)}</span>
				${t.status ? pill(t.status, t.outcome) : ''}
				<span class="btc-task-meta">
					<span>${esc([t.id, t.kind === 'Sub' ? __('Sub-task') : '', t.owner_name].filter(Boolean).join(' · '))}</span>
					${this.due_html(t)}
				</span>
			</button>`;
	}

	due_html(t) {
		if (!t.due_on || t.outcome !== 'open') return '';
		const days = frappe.datetime.get_diff(t.due_on, frappe.datetime.get_today());
		if (days < 0) return `<span class="is-late">${days === -1 ? __('1 day late') : __('{0} days late', [-days])}</span>`;
		const near = [__('Due today'), __('Due tomorrow')][days];
		return `<span>${near || __('Due in {0} days', [days])}</span>`;
	}

	// Selecting

	select(id) {
		const task = this.tasks.find((t) => t.id === id);
		if (!task) return;
		this.selected = id;
		this.mark_selected();
		this.details.show(task);
	}

	/** The details never show a task that the filters left out. */
	keep_selection_in(tasks) {
		if (!tasks.some((t) => t.id === this.selected)) {
			this.selected = '';
			this.details.clear(tasks.length ? '' : __('No task to show for these filters.'));
		}
		this.mark_selected();
	}

	mark_selected() {
		this.$root.find('.btc-task').removeClass('is-active').filter((_, el) => el.dataset.id === this.selected).addClass('is-active');
	}

	bind_events() {
		// Not the search box: it redraws while typing, and its change event comes
		// with the click on a task, which a redraw would swallow.
		this.$root.on('change', '.bdu-filters :input', () => this.show());
		this.$root.on('input', '#btc-search', frappe.utils.debounce(() => this.show(), 200));
		this.$root.on('click', '#btc-reset', () => { this.group = ''; this.$root.find('#btc-search').val(''); this.filter_bar.reset(); });
		this.$root.on('click', '#btc-refresh', () => this.load());
		this.$root.on('click', '[data-group]', (e) => {
			const key = e.currentTarget.dataset.group;
			this.group = key === this.group ? '' : key;
			this.show();
		});
		this.$root.on('click', '.btc-task', (e) => {
			this.select(e.currentTarget.dataset.id);
			// On a small screen the details are below the tree.
			if (window.innerWidth <= 1100) this.$root.find('.btc-detail')[0].scrollIntoView({ behavior: 'smooth' });
		});
		// Remember what a person opened, not what a short result list opens by itself.
		this.$root.on('click', '.btc-node > summary', (e) => {
			const node = e.currentTarget.parentElement;
			this.open_nodes[node.open ? 'delete' : 'add'](node.dataset.key);
		});
	}

	render() {
		const field = (id, label, input) => `<div class="bdu-field"><label for="btc-${id}">${label}</label>${input}</div>`;
		const select = (id, label, all, options) =>
			field(id, label, `<select id="btc-${id}"><option value="">${all}</option>${options || ''}</select>`);
		const date = (id, label) => field(id, label, `<input type="date" id="btc-${id}">`);
		const color = crm_customization.BDTaskDetails.stage_color;
		const kpi = (group, label) => `
			<button type="button" class="bdu-panel bdu-kpi" data-group="${group}" style="--tone:${group ? color(group) : 'var(--cc-brand)'}">
				<div class="bdu-kpi-label">${label}</div><div class="bdu-kpi-value">0</div><div class="bdu-kpi-sub"></div>
			</button>`;
		const stat = (group, label, tone) => `
			<button type="button" class="bdu-stat ${tone || ''}" data-group="${group}">
				<div class="bdu-kpi-label">${label}</div><div class="bdu-kpi-value">0</div>
			</button>`;

		this.$root = $(`
			<div class="bdu btc-page">
				<div class="bdu-head">
					<h1>${__('BD Task Center')}</h1>
					<button type="button" class="bdu-btn" id="btc-refresh">${__('Refresh')}</button>
				</div>
				<div class="bdu-body">
					<div class="bdu-panel bdu-filters">
						<div class="bdu-filter-row">
							<div class="bdu-fields">
								${select('owner', __('Assigned to'), __('Everyone'))}
								${select('subsidiary', __('Subsidiary company'), __('All companies'))}
								${select('client', __('Client'), __('All clients'))}
								${select('status', __('Status'), __('All'))}
								${date('due', __('Due by'))}
							</div>
							<div class="bdu-filter-actions">
								<button type="button" class="bdu-btn bdu-more-btn" aria-expanded="false">${__('More filters')} <span class="bdu-more-count" style="display:none;"></span></button>
								<button type="button" class="bdu-btn" id="btc-reset">${__('Reset')}</button>
							</div>
						</div>
						<div class="bdu-fields bdu-more">
							${date('from', __('Requested from'))}
							${date('to', __('Requested to'))}
							${select('source', __('Source'), __('New and old'), `<option value="New">${__('New BD Tasks')}</option><option value="Old">${__('Old tasks')}</option><option value="Sub">${__('Sub-tasks')}</option>`)}
						</div>
						<div class="bdu-tags" style="display:none;"></div>
					</div>
					<div class="bdu-message" style="display:none;"></div>
					<div class="bdu-kpis btc-kpis">
						${kpi('', __('Total BD tasks'))}
						${['Registration', 'Prequalification', 'PQ Project', 'RFQ Invitation'].map((stage) => kpi(stage, __(stage))).join('')}
					</div>
					<div class="bdu-panel bdu-strip">
						${stat('open', __('Open'))}
						${stat('overdue', __('Overdue'), 'is-bad')}
						${stat('won', __('Successful'))}
						${stat('lost', __('Not successful'))}
						${stat('none', __('No stage'))}
						${stat('sub', __('Sub-tasks'))}
					</div>
					<div class="btc-split">
						<div class="bdu-panel btc-side">
							<div class="btc-side-head">
								<div class="btc-side-title">${__('Tasks')}<span></span></div>
								<div class="bdu-field"><input type="text" id="btc-search" placeholder="${__('Search task, client, GBS or person')}" aria-label="${__('Search tasks')}"></div>
							</div>
							<div class="btc-tree"></div>
						</div>
						<div class="bdu-panel btc-detail"></div>
					</div>
				</div>
			</div>
		`);
		$(this.page.main).empty().append(this.$root);
		crm_customization.add_theme_toggle(this.$root.find('.bdu-head'));
	}
};
