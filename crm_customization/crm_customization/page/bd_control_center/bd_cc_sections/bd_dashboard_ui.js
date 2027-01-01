// Copyright (c) 2026, Finbyz and contributors
// For license information, please see license.txt
//
// Header, filter bar and look shared by the BD dashboards. The colors are the
// ones of bd_control_center.css, so all BD pages look like one product.

frappe.provide('crm_customization');

/** The value of a color variable, for charts, which cannot read CSS. */
crm_customization.bdu_color = function (name) {
	const root = document.querySelector('.bdu') || document.documentElement;
	return getComputedStyle(root).getPropertyValue(name).trim();
};

/** Calls `redraw` when someone switches between day and night. */
crm_customization.bdu_on_theme_change = function (redraw) {
	new MutationObserver(redraw).observe(document.documentElement, {
		attributes: true,
		attributeFilter: ['data-theme'],
	});
};

/**
 * Filters of a dashboard. It reads the inputs that are already in the page:
 * those marked `bdu-more` stay hidden until asked for, and each filled one
 * gets a tag that can be removed.
 */
crm_customization.BDDashboardFilters = class {
	constructor($bar, apply) {
		this.$bar = $bar;
		this.apply = apply;
		this.$inputs = $bar.find('.bdu-field select, .bdu-field input');
		this.$more = $bar.find('.bdu-more-btn').on('click', () => this.toggle_more());
		$bar.on('click', '.bdu-tag button', (e) => this.clear($(e.currentTarget).data('for')));
		$bar.on('keydown', 'input', (e) => { if (e.key === 'Enter') this.apply(); });
		this.show_state();
	}

	toggle_more(open) {
		const is_open = this.$bar.toggleClass('is-open', open).hasClass('is-open');
		this.$more.attr('aria-expanded', is_open);
	}

	clear(id) {
		this.$bar.find('#' + id).val('');
		this.apply();
	}

	reset() {
		this.$inputs.val('');
		this.apply();
	}

	/** Show what the numbers on the page are filtered by. Call it when they load. */
	show_state() {
		const esc = frappe.utils.escape_html;
		const used = this.$inputs.filter((_, el) => el.value).get();
		const tags = used.map((el) => {
			const label = $(el).closest('.bdu-field').find('label').text();
			let value = el.tagName === 'SELECT' ? el.selectedOptions[0].text : el.value;
			if (el.type === 'date') value = frappe.datetime.str_to_user(value);
			return `<span class="bdu-tag">${esc(label)}: <b>${esc(value)}</b>` +
				`<button type="button" data-for="${el.id}" aria-label="${esc(__('Remove filter {0}', [label]))}">&times;</button></span>`;
		});
		this.$bar.find('.bdu-tags').html(tags.join('')).toggle(!!tags.length);

		const hidden = used.filter((el) => $(el).closest('.bdu-more').length).length;
		this.$more.find('.bdu-more-count').text(hidden || '').toggle(!!hidden);
	}
};

crm_customization.add_bd_dashboard_styles = function () {
	if (document.getElementById('bdu-styles')) return;
	const style = document.createElement('style');
	style.id = 'bdu-styles';
	style.textContent = `
		.bdu {
			--cc-canvas: #f4f6fa; --cc-surface: #ffffff; --cc-sunken: #f8fafc;
			--cc-line: #e4e9f0; --cc-line-strong: #cfd8e3; --cc-track: #e9eef5;
			--cc-ink: #14213d; --cc-text: #334155; --cc-muted: #5b6b82;
			--cc-brand: #1d4ed8; --cc-brand-strong: #1e40af; --cc-brand-soft: #edf3ff; --cc-on-brand: #ffffff;
			--cc-good: #14733a; --cc-good-soft: #e9f8ef;
			--cc-bad: #b42318; --cc-bad-soft: #fdeeec;
			--cc-wait: #935a00; --cc-wait-soft: #fef3d6;
			--stage-registration: #2563eb; --stage-pq: #f59e0b; --stage-pq-project: #8b5cf6; --stage-rfq: #10b981;
			--cc-ring: 0 0 0 3px rgba(37, 99, 235, 0.16);
			--cc-shadow: 0 1px 2px rgba(20, 33, 61, 0.05), 0 2px 8px rgba(20, 33, 61, 0.04);
			min-height: 100vh; background: var(--cc-canvas); color: var(--cc-text); font-size: 13px;
		}
		[data-theme="dark"] .bdu {
			--cc-canvas: #12161f; --cc-surface: #1b2230; --cc-sunken: #212a3a;
			--cc-line: #2d3850; --cc-line-strong: #41506d; --cc-track: #2a3448;
			--cc-ink: #eef3fc; --cc-text: #cbd5e6; --cc-muted: #9aa9c0;
			--cc-brand: #5b8def; --cc-brand-strong: #7aa5f7; --cc-brand-soft: #22345a; --cc-on-brand: #0d1526;
			--cc-good: #6fd397; --cc-good-soft: #17382a;
			--cc-bad: #fb9a90; --cc-bad-soft: #42211f;
			--cc-wait: #f5c65b; --cc-wait-soft: #3d3118;
			--stage-registration: #5b8def; --stage-pq: #f5b041; --stage-pq-project: #a78bfa; --stage-rfq: #34d399;
			--cc-shadow: none;
		}
		.bdu a { color: var(--cc-brand); font-weight: 600; text-decoration: none; }
		.bdu a:hover { text-decoration: underline; }
		.bdu :is(button, select, input, a):focus-visible { outline: none; box-shadow: var(--cc-ring); }

		/* Header */
		.bdu-head {
			display: flex; align-items: center; gap: 12px; padding: 16px 24px;
			background: var(--cc-surface); border-bottom: 1px solid var(--cc-line);
		}
		.bdu-head::before {
			content: ''; flex: 0 0 36px; height: 36px; border-radius: 10px;
			background: #1d4ed8 url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 19V11M10 19V5M16 19v-6M21 19H3'/%3E%3C/svg%3E") center / 20px no-repeat;
		}
		.bdu-head h1 {
			flex: 1; min-width: 0; margin: 0; font-size: 20px; line-height: 26px; font-weight: 700;
			letter-spacing: -0.015em; color: var(--cc-ink);
		}
		.bdu .bd-cc-theme-toggle {
			flex: 0 0 36px; height: 36px; padding: 0; border-radius: 8px; cursor: pointer;
			border: 1px solid var(--cc-line-strong);
			background: var(--cc-surface) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%235b6b82' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z'/%3E%3C/svg%3E") center / 18px no-repeat;
		}
		[data-theme="dark"] .bdu .bd-cc-theme-toggle {
			background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23fbbf4a' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='4'/%3E%3Cpath d='M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4'/%3E%3C/svg%3E");
		}
		.bdu .bd-cc-theme-toggle:hover { border-color: var(--cc-brand); background-color: var(--cc-brand-soft); }
		.bdu-body { display: flex; flex-direction: column; gap: 20px; padding: 20px 24px 40px; }

		/* Buttons */
		.bdu-btn {
			display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 34px; padding: 0 14px;
			border: 1px solid var(--cc-line-strong); border-radius: 8px; background: var(--cc-surface);
			color: var(--cc-text); font-size: 13px; font-weight: 600; white-space: nowrap; cursor: pointer;
		}
		.bdu-btn:hover { background: var(--cc-brand-soft); border-color: var(--cc-brand); color: var(--cc-brand); }
		.bdu-btn.is-primary { background: var(--cc-brand); border-color: var(--cc-brand); color: var(--cc-on-brand); }
		.bdu-btn.is-primary:hover { background: var(--cc-brand-strong); border-color: var(--cc-brand-strong); }
		.bdu-btn.is-small { height: 28px; padding: 0 10px; font-size: 12px; border-radius: 7px; }
		.bdu-btn:disabled { opacity: 0.45; pointer-events: none; }

		/* Filters */
		.bdu-filters { padding: 14px 16px; }
		.bdu-filter-row { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px; }
		.bdu-fields {
			flex: 1 1 640px; display: grid; gap: 12px;
			grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
		}
		.bdu-more { display: none; margin-top: 12px; }
		.bdu-filters.is-open .bdu-more { display: grid; }
		.bdu-field label {
			display: block; margin: 0 0 4px; font-size: 12px; line-height: 16px; font-weight: 500; color: var(--cc-muted);
		}
		.bdu-field :is(select, input) {
			width: 100%; height: 34px; padding: 0 10px; border: 1px solid var(--cc-line-strong); border-radius: 8px;
			background: var(--cc-surface); color: var(--cc-ink); font-size: 13px; text-overflow: ellipsis;
		}
		.bdu-field :is(select, input):focus { outline: none; border-color: var(--cc-brand); box-shadow: var(--cc-ring); }
		[data-theme="dark"] .bdu-field :is(select, input) { color-scheme: dark; }
		.bdu-filter-actions { display: flex; gap: 8px; }
		.bdu-more-count {
			min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; background: var(--cc-brand);
			color: var(--cc-on-brand); font-size: 11px; line-height: 18px; text-align: center;
		}
		.bdu-tags { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
		.bdu-tag {
			display: inline-flex; align-items: center; gap: 4px; height: 26px; padding: 0 4px 0 10px; border-radius: 13px;
			background: var(--cc-brand-soft); color: var(--cc-brand); font-size: 12px;
		}
		.bdu-tag b { font-weight: 600; }
		.bdu-tag button {
			width: 20px; height: 20px; padding: 0; border: 0; border-radius: 10px; background: transparent;
			color: inherit; font-size: 15px; line-height: 18px; cursor: pointer;
		}
		.bdu-tag button:hover { background: var(--cc-brand); color: var(--cc-on-brand); }

		/* Panels and numbers */
		.bdu-panel {
			background: var(--cc-surface); border: 1px solid var(--cc-line); border-radius: 12px; box-shadow: var(--cc-shadow);
		}
		.bdu-message { padding: 10px 14px; border-radius: 8px; background: var(--cc-wait-soft); color: var(--cc-wait); }
		.bdu-kpis { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); }
		.bdu-kpi {
			--tone: var(--cc-brand);
			position: relative; overflow: hidden; display: block; width: 100%; padding: 14px 18px 14px 20px; text-align: left;
		}
		.bdu-kpi::before { content: ''; position: absolute; inset: 0 auto 0 0; width: 4px; background: var(--tone); }
		.bdu-kpi-label { font-size: 13px; line-height: 18px; font-weight: 600; color: var(--cc-text); }
		.bdu-kpi-value {
			font-size: 30px; line-height: 38px; font-weight: 700; letter-spacing: -0.02em; color: var(--cc-ink);
			font-variant-numeric: tabular-nums;
		}
		.bdu-kpi-sub { font-size: 12px; line-height: 16px; color: var(--cc-muted); }
		button.bdu-kpi { cursor: pointer; }
		button.bdu-kpi:hover { border-color: var(--tone); }
		button.bdu-kpi:hover .bdu-kpi-sub { color: var(--cc-brand); }

		/* A strip of smaller numbers in one panel */
		.bdu-strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); overflow: hidden; }
		.bdu-stat {
			padding: 12px 18px; border: 0; background: transparent; text-align: left;
			box-shadow: 1px 0 0 var(--cc-line), 0 1px 0 var(--cc-line);
		}
		.bdu-stat .bdu-kpi-label { font-size: 12px; line-height: 16px; font-weight: 500; color: var(--cc-muted); }
		.bdu-stat .bdu-kpi-value { font-size: 20px; line-height: 28px; }
		.bdu-stat.is-bad .bdu-kpi-value { color: var(--cc-bad); }
		.bdu-stat.is-wait .bdu-kpi-value { color: var(--cc-wait); }
		button.bdu-stat { cursor: pointer; }
		button.bdu-stat .bdu-kpi-label::after { content: ' \\203A'; font-weight: 700; }
		.bdu-stat.is-zero .bdu-kpi-value { color: var(--cc-ink); }
		button.bdu-stat:hover { background: var(--cc-brand-soft); }
		button.bdu-stat:hover .bdu-kpi-label { color: var(--cc-brand); }

		/* Chart panels */
		.bdu-charts { display: grid; gap: 20px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
		.bdu-panel-head { display: flex; align-items: center; gap: 8px; padding: 14px 18px 0; }
		.bdu-panel-title { flex: 1; min-width: 0; font-size: 14px; line-height: 20px; font-weight: 700; color: var(--cc-ink); }
		.bdu-switch { display: inline-flex; padding: 2px; border-radius: 8px; background: var(--cc-track); }
		.bdu-switch button {
			height: 24px; padding: 0 10px; border: 0; border-radius: 6px; background: transparent;
			color: var(--cc-muted); font-size: 12px; font-weight: 600; cursor: pointer;
		}
		.bdu-switch button:hover { color: var(--cc-ink); }
		.bdu-switch button.active { background: var(--cc-surface); color: var(--cc-brand); box-shadow: 0 1px 2px rgba(20, 33, 61, 0.14); }
		.bdu-icon-btn {
			display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0;
			border: 0; border-radius: 7px; background: transparent; color: var(--cc-muted); cursor: pointer;
		}
		.bdu-icon-btn:hover { background: var(--cc-brand-soft); color: var(--cc-brand); }

		/* Bars: name, bar and number keep the same lanes on every row */
		.bdu-bars { display: flex; flex-direction: column; gap: 12px; width: 100%; }
		.bdu-bar { display: grid; grid-template-columns: 150px minmax(0, 1fr) 36px; align-items: center; gap: 12px; }
		.bdu-bar-name { overflow: hidden; font-weight: 500; color: var(--cc-text); white-space: nowrap; text-overflow: ellipsis; }
		.bdu-bar-track { display: flex; height: 10px; overflow: hidden; border-radius: 5px; background: var(--cc-track); }
		.bdu-bar-value { font-weight: 700; color: var(--cc-ink); text-align: right; font-variant-numeric: tabular-nums; }
		.bdu-legend { display: flex; flex-wrap: wrap; gap: 6px 18px; font-size: 12px; color: var(--cc-muted); }
		.bdu-legend span { display: inline-flex; align-items: center; gap: 6px; }
		.bdu-legend i { width: 9px; height: 9px; border-radius: 3px; }

		/* Tables */
		.bdu-table-wrap { width: 100%; overflow-x: auto; }
		.bdu-table { width: 100%; border-collapse: collapse; font-size: 13px; }
		.bdu-table th {
			padding: 9px 12px; border-bottom: 1px solid var(--cc-line); background: var(--cc-sunken); color: var(--cc-muted);
			font-size: 12px; font-weight: 600; text-align: left; white-space: nowrap;
		}
		.bdu-table td { padding: 9px 12px; border-bottom: 1px solid var(--cc-line); color: var(--cc-text); white-space: nowrap; }
		.bdu-table tbody tr:last-child td { border-bottom: 0; }
		.bdu-table tbody tr:hover td { background: var(--cc-sunken); }
		.bdu-table .is-number { text-align: right; font-variant-numeric: tabular-nums; }
		.bdu-table .is-wrap { min-width: 220px; white-space: normal; }
		.bdu-empty { padding: 36px 16px; color: var(--cc-muted); text-align: center; }
		.bdu-pill {
			display: inline-block; padding: 0 8px; border-radius: 6px; background: var(--cc-track); color: var(--cc-text);
			font-size: 12px; line-height: 20px; font-weight: 600; white-space: nowrap;
		}
		.bdu-pill.is-good { background: var(--cc-good-soft); color: var(--cc-good); }
		.bdu-pill.is-bad { background: var(--cc-bad-soft); color: var(--cc-bad); }
		.bdu-pill.is-wait { background: var(--cc-wait-soft); color: var(--cc-wait); }
		.bdu-pill.is-info { background: var(--cc-brand-soft); color: var(--cc-brand); }
		.bdu-none { color: var(--cc-muted); }

		/* Tabs */
		.bdu-tabbar {
			display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; padding: 0 16px; border-bottom: 1px solid var(--cc-line);
		}
		.bdu-tabs { flex: 1 1 auto; display: flex; overflow-x: auto; scrollbar-width: none; }
		.bdu-tab {
			padding: 13px 12px 11px; border: 0; border-bottom: 3px solid transparent; background: transparent;
			color: var(--cc-muted); font-size: 13px; line-height: 18px; font-weight: 600; white-space: nowrap; cursor: pointer;
		}
		.bdu-tab:hover { color: var(--cc-ink); }
		.bdu-tab.active { border-bottom-color: var(--cc-brand); color: var(--cc-brand); }
		.bdu-tools { display: flex; align-items: center; gap: 8px; padding: 8px 0; font-size: 12px; color: var(--cc-muted); }

		@media (max-width: 1100px) { .bdu-charts { grid-template-columns: minmax(0, 1fr); } }
		@media (max-width: 640px) {
			.bdu-head, .bdu-body { padding-left: 14px; padding-right: 14px; }
			.bdu-fields { flex-basis: 100%; }
			.bdu-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
			.bdu-bar { grid-template-columns: 104px minmax(0, 1fr) 32px; }
			.bdu-tools { flex-wrap: wrap; }
		}
	`;
	document.head.appendChild(style);
};
