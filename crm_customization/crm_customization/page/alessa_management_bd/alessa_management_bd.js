// Copyright (c) 2026, Finbyz and contributors
// For license information, please see license.txt
frappe.provide('crm_customization');

{% include "crm_customization/crm_customization/page/bd_control_center/bd_cc_sections/theme_toggle.js" %}
{% include "crm_customization/crm_customization/page/bd_control_center/bd_cc_sections/bd_dashboard_ui.js" %}

// Escape any record value before it is placed in HTML.
crm_customization.amb_esc = function(value) {
    return frappe.utils.escape_html(value === null || value === undefined ? '' : String(value));
};

// Make a value safe for one CSV cell: double the quotes, and stop spreadsheet
// programs from running text that starts with = + - @ as a formula.
crm_customization.amb_csv_cell = function(value) {
    var text = value === null || value === undefined ? '' : String(value);
    var is_plain_number = /^-?\d+(\.\d+)?$/.test(text);
    if (!is_plain_number && /^[=+\-@\t\r]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
};

function init_alessa_mgmt_dashboard(wrapper) {
    var page = frappe.ui.make_app_page({
        parent: wrapper,
        title: 'Business Development Management Dashboard',
        single_column: true
    });

    // Build the dashboard immediately so cards/tables always render,
    // even if Chart.js cannot be loaded.
    var instance = new crm_customization.AlessaManagementBDDashboard(page);

    // Charts are drawn once the library is available.
    crm_customization.load_chartjs().then((ok) => {
        if (ok) instance.render_all_charts();
    });
}

frappe.pages['alessa_management_bd'] = frappe.pages['alessa_management_bd'] || {};
frappe.pages['alessa_management_bd'].on_page_load = init_alessa_mgmt_dashboard;

frappe.pages['alessa-management-bd'] = frappe.pages['alessa-management-bd'] || {};
frappe.pages['alessa-management-bd'].on_page_load = init_alessa_mgmt_dashboard;

crm_customization.load_chartjs = function() {
    return new Promise((resolve) => {
        if (window.Chart) { resolve(true); return; }

        // Chart.js is loaded from CDN.
        // Pinned version with Subresource Integrity: the browser refuses the
        // file if the CDN serves anything other than these exact bytes.
        var sources = [
            { src: 'https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js', integrity: 'sha384-e6nUZLBkQ86NJ6TVVKAeSaK8jWa3NhkYWZFomE39AvDbQWeie9PlQqM3pmYW5d1g' },
            { src: 'https://unpkg.com/chart.js@4.4.0/dist/chart.umd.js', integrity: 'sha384-FcQlsUOd0TJjROrBxhJdUhXTUgNJQxTMcxZe6nHbaEfFL1zjQ+bq/uRoBQxb0KMo' }
        ];

        var idx = 0;
        var try_next = function() {
            if (idx >= sources.length) {
                resolve(false);
                return;
            }
            var source = sources[idx++];
            var script = document.createElement('script');
            script.src = source.src;
            script.integrity = source.integrity;
            script.crossOrigin = 'anonymous';
            script.async = false;
            script.onload = function() {
                if (window.Chart) resolve(true);
                else try_next();
            };
            script.onerror = try_next;
            document.head.appendChild(script);
        };

        try_next();
    });
};

/* Shared Chart.js legend styling - keeps spacing consistent across charts */
crm_customization.LEGEND_LABELS = {
    color: '#475569',
    font: { size: 11, weight: '600' },
    usePointStyle: true,
    pointStyle: 'rectRounded',
    boxWidth: 8,
    boxHeight: 8,
    padding: 18,
    useBorderRadius: true,
    borderRadius: 4
};

crm_customization.apply_legend_margin = function(chart, margin) {
    if (!chart.legend || chart.legend._fitOverridden) return;
    var fit = chart.legend.fit;
    var extraMargin = margin || 22;
    chart.legend.fit = function() {
        fit.call(this);
        this.height += extraMargin;
    };
    chart.legend._fitOverridden = true;
};

crm_customization.LEGEND_MARGIN_PLUGIN = {
    id: 'legendMargin',
    beforeInit: function(chart) {
        crm_customization.apply_legend_margin(chart, 22);
    },
    beforeUpdate: function(chart) {
        crm_customization.apply_legend_margin(chart, 22);
    }
};

crm_customization.BAR_VALUE_PLUGIN = {
    id: 'barValuesAbove',
    afterDatasetsDraw: function(chart) {
        var ctx = chart.ctx;
        chart.data.datasets.forEach(function(dataset, i) {
            var meta = chart.getDatasetMeta(i);
            if (meta.hidden) return;
            meta.data.forEach(function(element, index) {
                var val = dataset.data[index];
                if (val !== null && val !== undefined && val > 0) {
                    ctx.save();
                    ctx.fillStyle = crm_customization.bdu_color('--cc-ink');
                    ctx.font = '700 11px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'bottom';
                    ctx.fillText(String(val), element.x, element.y - 3);
                    ctx.restore();
                }
            });
        });
    }
};

crm_customization.show_chart_error = function() {
    // Note: keep the <canvas> in place. If Chart.js loads later the
    // charts still draw, so the message is only appended, never replacing.
    ['pipeline', 'reg_vs_pq', 'progress'].forEach(function(name) {
        var el = document.getElementById('amb-chart-' + name + '-container');
        if (el && !el.querySelector('.amb-chart-error')) {
            var note = document.createElement('div');
            note.className = 'amb-chart-error';
            note.textContent = 'Chart library unavailable - use the Table view for this data.';
            el.appendChild(note);
        }
    });
};

crm_customization.AlessaManagementBDDashboard = class {
    constructor(page) {
        this.ATTENTION_LABELS = ["Overdue Actions", "Due Next 14 Days", "High Priority", "Stale Follow-up >30d"];
        this.ATTENTION_COLORS = ["#dc4a3d", "#f59e0b", "#8b5cf6", "#7c8da5"];

        // Also the columns of the CSV file.
        this.ACTION_COLUMNS = [
            { key: 'action_status', label: 'Action status' },
            { key: 'task_id', label: 'Task' },
            { key: 'client', label: 'Client' },
            { key: 'scope', label: 'Scope', cls: 'is-wrap' },
            { key: 'owner', label: 'Owner' },
            { key: 'target_date', label: 'Target date' },
            { key: 'days_to_due', label: 'Days to due', cls: 'is-number' },
            { key: 'stage', label: 'BD Stage' },
            { key: 'pipeline', label: 'Client Pipeline' },
            { key: 'registration', label: 'Registration' },
            { key: 'pq', label: 'PQ' },
            { key: 'priority', label: 'Priority' },
            { key: 'last_followup', label: 'Last follow-up' },
            { key: 'next_action', label: 'Next action' },
        ];
        this.action_filter = '';
        // Grey for no work, then the stage colors of the BD Control Center, in the order of the work.
        this.PIPELINE_COLORS = ['#94a3b8', '#93b4f5', '#2563eb', '#fbbf4a', '#d97706', '#10b981'];

        this.page = page;
        this.filters = {};
        this.charts = {};
        this.dashboard_data = {};
        this.active_tab = 'priority_actions';
        this.current_page = 1;
        this.page_length = 20;
        this._report_request_seq = 0;

        crm_customization.add_bd_dashboard_styles();
        this.setup_page();
        this.filter_bar = new crm_customization.BDDashboardFilters($('#amb-filters'), () => {
            this.current_page = 1;
            this.load_dashboard_data();
        });
        crm_customization.bdu_on_theme_change(() => this.render_all_charts());
        this.load_filter_options();
        this.load_dashboard_data();
        this.bind_events();
    }

    setup_page() {
        const field = (id, label, input) => `
            <div class="bdu-field"><label for="amb-filter-${id}">${label}</label>${input}</div>`;
        const select = (id, label, all) =>
            field(id, label, `<select id="amb-filter-${id}"><option value="">${all || 'All'}</option></select>`);
        const date = (id, label) => field(id, label, `<input type="date" id="amb-filter-${id}">`);
        // English names: the server compares them as they are.
        const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
            'October', 'November', 'December'].map((month) => `<option>${month}</option>`).join('');

        const kpi = (id, label, sub, tone, attrs) => `
            <${attrs ? 'button type="button"' : 'div'} class="bdu-panel bdu-kpi" style="--tone:var(${tone})" ${attrs || ''}>
                <div class="bdu-kpi-label">${label}</div>
                <div class="bdu-kpi-value" id="stat-${id}">0</div>
                <div class="bdu-kpi-sub" id="stat-${id}-sub">${sub}</div>
            </${attrs ? 'button' : 'div'}>`;
        const stat = (id, label, tone, action) => `
            <${action ? 'button type="button"' : 'div'} class="bdu-stat ${tone || ''}" ${action ? `data-show="${action}"` : ''}>
                <div class="bdu-kpi-label">${label}</div>
                <div class="bdu-kpi-value" id="stat-${id}">0</div>
            </${action ? 'button' : 'div'}>`;

        const download_icon = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg>';
        const box = (key, table_id, title, body) => `
            <div class="bdu-panel amb-chart-box" data-box="${key}">
                <div class="bdu-panel-head">
                    <span class="bdu-panel-title amb-box-title">${title}</span>
                    <button type="button" class="bdu-icon-btn amb-box-download" title="Download image" aria-label="Download ${title} as image">${download_icon}</button>
                    <div class="bdu-switch">
                        <button type="button" class="amb-box-btn amb-btn-chart active">Chart</button>
                        <button type="button" class="amb-box-btn amb-btn-table">Table</button>
                    </div>
                </div>
                ${body}
                <div class="amb-box-body is-top amb-view-table" id="amb-table-${table_id}" style="display:none;"></div>
            </div>`;
        const canvas = (id) => `
            <div class="amb-box-body amb-canvas-body amb-view-chart" id="amb-chart-${id}-container"><canvas id="amb-chart-${id}"></canvas></div>`;

        $(this.page.main).empty().append(`
            <div class="bdu amb-dashboard-wrapper">
                <div class="bdu-head">
                    <h1>Business Development Management Dashboard</h1>
                    <button type="button" class="bdu-btn" id="amb-refresh">Refresh</button>
                </div>
                <div class="bdu-body">
                    <div class="bdu-panel bdu-filters" id="amb-filters">
                        <div class="bdu-filter-row">
                            <div class="bdu-fields">
                                ${select('customer', 'Customer', 'All customers')}
                                ${select('subsidiary', 'Subsidiary company', 'All companies')}
                                ${select('stage', 'Opportunity stage')}
                                ${select('assigned', 'Assigned to', 'Everyone')}
                                ${date('from-date', 'From date')}
                                ${date('to-date', 'To date')}
                            </div>
                            <div class="bdu-filter-actions">
                                <button type="button" class="bdu-btn bdu-more-btn" aria-expanded="false">More filters <span class="bdu-more-count" style="display:none;"></span></button>
                                <button type="button" class="bdu-btn" id="amb-reset-filters">Reset</button>
                                <button type="button" class="bdu-btn is-primary" id="amb-apply-filters">Apply</button>
                            </div>
                        </div>
                        <div class="bdu-fields bdu-more">
                            ${field('scope', 'Client or scope', '<input type="text" id="amb-filter-scope" placeholder="Search">')}
                            ${select('reg-status', 'Registration status')}
                            ${select('pq-status', 'PQ status')}
                            ${select('category', 'Client category')}
                            ${select('priority', 'Priority')}
                            ${field('month', 'Activity month', `<select id="amb-filter-month"><option value="">All</option>${months}</select>`)}
                        </div>
                        <div class="bdu-tags" style="display:none;"></div>
                    </div>

                    <div class="bdu-message" id="amb-message" style="display:none;"></div>

                    <div class="bdu-kpis">
                        ${kpi('clients-records', 'Clients / Records', '', '--cc-brand', 'data-show="all"')}
                        ${kpi('reg-completed', 'Registrations completed', 'Once for each company and client', '--stage-registration')}
                        ${kpi('pq-completed', 'PQ completed', 'Prequalification and PQ Project', '--stage-pq')}
                        ${kpi('rfq-active', 'RFQ active', 'Open RFQ invitations', '--stage-rfq')}
                    </div>

                    <div class="bdu-panel bdu-strip">
                        ${stat('overdue-actions', 'Overdue', 'is-bad', 'overdue')}
                        ${stat('due-next-14', 'Due in the next 14 days', 'is-wait', 'due')}
                        ${stat('high-priority', 'High priority', '', 'high')}
                        ${stat('reg-pending', 'Registrations pending')}
                        ${stat('pq-pending', 'PQ pending')}
                        ${stat('direct', 'Direct invitations')}
                    </div>

                    <div class="bdu-charts">
                        ${box('pipeline', 'pipeline', 'BD Pipeline', '<div class="amb-box-body is-top amb-view-chart" id="amb-chart-pipeline-container"></div>')}
                        ${box('reg_vs_pq', 'reg-vs-pq', 'Registration vs PQ Status', canvas('reg-vs-pq'))}
                        ${box('attention', 'attention', 'Management Attention', `
                            <div class="amb-box-body amb-attention amb-view-chart">
                                <div class="amb-donut-wrapper">
                                    <canvas id="amb-chart-attention"></canvas>
                                    <div class="amb-donut-center">
                                        <div class="amb-donut-number" id="amb-signals-total">0</div>
                                        <div class="amb-donut-label">signals</div>
                                    </div>
                                </div>
                                <div class="amb-attention-legend" id="amb-attention-legend-list"></div>
                            </div>`)}
                        ${box('progress', 'progress', 'Monthly Progress', canvas('progress'))}
                        ${box('owner_perf', 'owner-perf', 'Owner Performance', '<div class="amb-box-body is-top amb-view-chart"><div class="amb-stack amb-owners" id="amb-owner-perf-list"></div></div>')}
                        ${box('data_completeness', 'completeness', 'Data Completeness', '<div class="amb-box-body is-top amb-view-chart"><div class="amb-stack" id="amb-completeness-list"></div></div>')}
                    </div>

                    <div class="bdu-panel" id="amb-lists">
                        <div class="bdu-tabbar">
                            <div class="bdu-tabs">
                                <button type="button" class="bdu-tab amb-tab-btn active" data-tab="priority_actions">Priority Actions</button>
                                <button type="button" class="bdu-tab amb-tab-btn" data-tab="registration_qualification">Registration &amp; Qualification</button>
                                <button type="button" class="bdu-tab amb-tab-btn" data-tab="business_request_insights">Business Request Insights</button>
                            </div>
                            <div class="bdu-tools">
                                <span class="bdu-tag" id="amb-action-filter" style="display:none;"><b></b><button type="button" aria-label="Show all actions">&times;</button></span>
                                <span id="amb-records-count">0 actionable records</span>
                                <button type="button" class="bdu-btn is-small" id="amb-download-csv">Download CSV</button>
                                <button type="button" class="bdu-btn is-small" id="amb-page-prev" disabled>Prev</button>
                                <span id="amb-page-info">Page 1/1</span>
                                <button type="button" class="bdu-btn is-small" id="amb-page-next" disabled>Next</button>
                            </div>
                        </div>
                        <div class="bdu-table-wrap" id="amb-tab-content-area"></div>
                    </div>
                </div>
            </div>
        `);
        crm_customization.add_theme_toggle($(this.page.main).find('.bdu-head'));
    }

    /** Open the list behind a number at the top of the page. */
    show_list(what) {
        const actions = { overdue: 'Overdue', due: 'Due in the next 14 days', high: 'High priority' };
        this.action_filter = actions[what] ? what : '';
        $('#amb-action-filter').toggle(!!this.action_filter).find('b').text(actions[what] || '');
        this.open_tab(actions[what] ? 'priority_actions' : 'registration_qualification');
        document.getElementById('amb-lists').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    priority_records() {
        const records = (this.dashboard_data && this.dashboard_data.priority_actions) || [];
        const matches = {
            overdue: (r) => r.action_status === 'Overdue',
            due: (r) => ['Due This Week', 'Due Next 14 Days'].includes(r.action_status),
            high: (r) => r.priority === 'High',
        }[this.action_filter];
        return matches ? records.filter(matches) : records;
    }

    open_tab(tab) {
        this._report_request_seq++;
        $('.amb-tab-btn').removeClass('active').filter(`[data-tab="${tab}"]`).addClass('active');
        this.active_tab = tab;
        this.current_page = 1;
        if (tab !== 'priority_actions') $('#amb-action-filter').hide();
        this.show_tab();
    }

    show_tab() {
        if (this.active_tab === 'priority_actions') {
            this.active_report = null;
            this.render_priority_actions_table(this.priority_records());
        } else {
            const report = this.active_tab === 'registration_qualification' ? 'Registration and Qualification' : 'Business Request Insights';
            this.load_query_report(report, '#amb-tab-content-area');
        }
    }

    load_filter_options() {
        var me = this;
        frappe.call({
            method: 'crm_customization.crm_customization.page.alessa_management_bd.alessa_management_bd.get_filter_options',
            callback: function(r) {
                if (r.message) {
                    var opts = r.message;

                    var $cust = $('#amb-filter-customer').empty().append('<option value="">All Customers</option>');
                    (opts.customers || []).forEach(function(c) {
                        $cust.append($('<option>', { value: c, text: c }));
                    });

                    var $sub = $('#amb-filter-subsidiary').empty().append('<option value="">All Subsidiary Companies</option>');
                    (opts.subsidiaries || []).forEach(function(s) {
                        $sub.append($('<option>', { value: s, text: s }));
                    });

                    var $stg = $('#amb-filter-stage').empty().append('<option value="">All</option>');
                    (opts.stages || []).forEach(function(st) {
                        $stg.append($('<option>', { value: st, text: st }));
                    });

                    var $reg = $('#amb-filter-reg-status').empty().append('<option value="">All</option>');
                    (opts.registration_statuses || []).forEach(function(rs) {
                        $reg.append($('<option>', { value: rs, text: rs }));
                    });

                    var $pq = $('#amb-filter-pq-status').empty().append('<option value="">All</option>');
                    (opts.pq_statuses || []).forEach(function(pq) {
                        $pq.append($('<option>', { value: pq, text: pq }));
                    });

                    var $cat = $('#amb-filter-category').empty().append('<option value="">All</option>');
                    (opts.categories || []).forEach(function(cat) {
                        $cat.append($('<option>', { value: cat, text: cat }));
                    });

                    var $usr = $('#amb-filter-assigned').empty().append('<option value="">All</option>');
                    (opts.users || []).forEach(function(u) {
                        $usr.append($('<option>', { value: u.name, text: u.full_name || u.name }));
                    });

                    var $prio = $('#amb-filter-priority').empty().append('<option value="">All</option>');
                    (opts.priorities || []).forEach(function(p) {
                        $prio.append($('<option>', { value: p, text: p }));
                    });
                }
            }
        });
    }

    get_filter_values() {
        return {
            customer: $('#amb-filter-customer').val(),
            subsidiary_company: $('#amb-filter-subsidiary').val(),
            client_scope: $('#amb-filter-scope').val(),
            opportunity_stage: $('#amb-filter-stage').val(),
            registration_status: $('#amb-filter-reg-status').val(),
            pq_status: $('#amb-filter-pq-status').val(),
            client_category: $('#amb-filter-category').val(),
            assigned_to: $('#amb-filter-assigned').val(),
            priority: $('#amb-filter-priority').val(),
            activity_month: $('#amb-filter-month').val(),
            from_date: $('#amb-filter-from-date').val(),
            to_date: $('#amb-filter-to-date').val()
        };
    }

    load_dashboard_data() {
        var me = this;
        var current_filters = this.get_filter_values();

        frappe.call({
            method: 'crm_customization.crm_customization.page.alessa_management_bd.alessa_management_bd.get_dashboard_data',
            args: { filters: current_filters },
            callback: function(r) {
                if (r && r.message) {
                    var data = r.message;
                    me.dashboard_data = data;

                    // Summary cards
                    $('#stat-clients-records').text(data.clients_records || 0);
                    $('#stat-clients-records-sub').text(__('With {0} stages. Show the list', [data.stage_rows || 0]));
                    $('#amb-message').text(data.message || '').toggle(!!data.message);
                    $('#stat-reg-completed').text(data.reg_completed || 0);
                    $('#stat-pq-completed').text(data.pq_completed || 0);
                    $('#stat-rfq-active').text(data.rfq_active || 0);
                    $('#stat-direct').text(data.direct || 0);
                    $('#stat-overdue-actions').text(data.overdue_actions || 0);
                    $('#stat-due-next-14').text(data.due_next_14 || 0);
                    $('#stat-high-priority').text(data.high_priority || 0);
                    $('#stat-reg-pending').text(data.reg_pending || 0);
                    $('#stat-pq-pending').text(data.pq_pending || 0);

                    // Table / HTML based sections
                    me.render_bd_pipeline_table(data.pipeline);
                    me.render_reg_vs_pq_table(data.reg_vs_pq);
                    me.render_management_attention_legend(data.management_attention);
                    me.render_monthly_progress_table(data.monthly_progress);
                    me.render_owner_performance(data.owner_performance);
                    me.render_data_completeness(data.data_completeness);

                    // Red and amber only when there is something to act on.
                    $('.bdu-stat').each(function() {
                        $(this).toggleClass('is-zero', $(this).find('.bdu-kpi-value').text() === '0');
                    });
                    me.filter_bar.show_state();
                    me.show_tab();
                }

                // Charts last, each guarded independently
                me.render_all_charts();
            },
            error: function() {
                frappe.msgprint({
                    title: __('Error'),
                    message: __('Failed to load dashboard data.'),
                    indicator: 'red'
                });
            }
        });
    }

    /* -------------------------------------------------------------
       Render every chart from the cached dashboard payload.
       Each chart is isolated so one failure cannot blank the page.
    ------------------------------------------------------------- */
    render_all_charts() {
        var data = this.dashboard_data || {};
        var jobs = [
            ['pipeline', () => this.render_bd_pipeline_chart(data.pipeline)],
            ['reg_vs_pq', () => this.render_reg_vs_pq_chart(data.reg_vs_pq)],
            ['attention', () => this.render_management_attention_chart(data.management_attention)],
            ['progress', () => this.render_monthly_progress_chart(data.monthly_progress)]
        ];

        if (!window.Chart) {
            crm_customization.show_chart_error();
            return;
        }

        // library is available now - drop any earlier "unavailable" note
        $('.amb-chart-error').remove();

        jobs.forEach(([name, fn]) => {
            try {
                fn();
            } catch (e) {
                console.error('ALESSA dashboard: chart "' + name + '" failed', e);
            }
        });
    }

    /* -------------------------------------------------------------
       Owner Performance Render
    ------------------------------------------------------------- */
    render_owner_performance(owner_data) {
        if (!owner_data) return;
        const esc = crm_customization.amb_esc;
        const share = (part, whole) => (whole ? Math.min((part / whole) * 100, 100) : 0);
        var html = `<div class="bdu-legend">
            <span><i style="background:var(--stage-registration)"></i>Registration completed</span>
            <span><i style="background:var(--stage-pq)"></i>PQ completed</span>
            <span><i style="background:var(--cc-track)"></i>Other assigned work</span>
        </div>`;
        var table_html = `<table class="bdu-table"><thead><tr><th>Owner</th><th class="is-number">Assigned</th><th class="is-number">Reg. completed</th><th class="is-number">PQ completed</th><th class="is-number">Overdue</th></tr></thead><tbody>`;

        owner_data.forEach(function(o) {
            const reg = share(o.reg_completed, o.assigned);
            const pq = Math.min(share(o.pq_completed, o.assigned), 100 - reg);
            html += `
                <div class="bdu-bar" title="${esc(o.name)}: ${o.assigned} assigned, ${o.reg_completed} registrations and ${o.pq_completed} PQ completed, ${o.overdue} overdue">
                    <span class="bdu-bar-name">${esc(o.name)}</span>
                    <span class="bdu-bar-track">
                        <span style="width:${reg}%; background:var(--stage-registration)"></span>
                        <span style="width:${pq}%; background:var(--stage-pq)"></span>
                    </span>
                    <span class="bdu-bar-value">${o.assigned}</span>
                    <span>${o.overdue ? `<span class="bdu-pill is-bad">${o.overdue} overdue</span>` : ''}</span>
                </div>`;
            table_html += `<tr><td>${esc(o.name)}</td><td class="is-number">${o.assigned}</td><td class="is-number">${o.reg_completed}</td><td class="is-number">${o.pq_completed}</td><td class="is-number">${o.overdue}</td></tr>`;
        });
        table_html += `</tbody></table>`;

        $('#amb-owner-perf-list').html(html);
        $('#amb-table-owner-perf').html(table_html);
    }

    /* -------------------------------------------------------------
       Data Completeness Render
    ------------------------------------------------------------- */
    render_data_completeness(comp_data) {
        if (!comp_data) return;

        var html = '';
        var table_html = `<table class="bdu-table"><thead><tr><th>Field</th><th class="is-number">Missing</th><th class="is-number">Filled in</th></tr></thead><tbody>`;

        (comp_data.fields || []).forEach(function(f) {
            html += `
                <div class="amb-comp">
                    <span class="bdu-bar-name">${f.field}</span>
                    <span class="bdu-bar-track"><span style="width:${f.percentage}%; background:var(--cc-brand)"></span></span>
                    <span class="bdu-bar-value">${Math.round(f.percentage)}%</span>
                    <small>${f.missing ? f.missing + ' missing' : 'complete'}</small>
                </div>`;
            table_html += `<tr><td>${f.field}</td><td class="is-number">${f.missing}</td><td class="is-number">${f.percentage}%</td></tr>`;
        });
        table_html += `</tbody></table>`;

        $('#amb-completeness-list').html(html);
        $('#amb-table-completeness').html(table_html);
    }

    /* -------------------------------------------------------------
       Priority Actions Table Render & Pagination
    ------------------------------------------------------------- */
    render_priority_actions_table(records) {
        records = records || [];
        this.all_priority_records = records;

        // Only update count/pagination controls when this tab is active
        if (this.active_tab === 'priority_actions') {
            this.update_table_pagination(records.length, 'actionable records');
        }

        var start = (this.current_page - 1) * this.page_length;
        var paged_recs = records.slice(start, start + this.page_length);

        $('#amb-tab-content-area').html(paged_recs.length ? `
            <table class="bdu-table">
                <thead><tr>${this.ACTION_COLUMNS.map((c) => `<th class="${c.cls || ''}">${c.label}</th>`).join('')}</tr></thead>
                <tbody>${paged_recs.map((r) => this.action_row_html(r)).join('')}</tbody>
            </table>` : '<div class="bdu-empty">Nothing needs action for these filters.</div>');
    }

    action_row_html(r) {
        const esc = crm_customization.amb_esc;
        const pill = (value, tone) => `<span class="bdu-pill ${tone || ''}">${esc(value)}</span>`;
        const text = (value) => (value ? esc(value) : '<span class="bdu-none">-</span>');
        const status = (value) => {
            if (value === 'N/A' || value === 'Blank') return '<span class="bdu-none">-</span>';
            if (value === 'Completed') return pill(value, 'is-good');
            if (['Rejected', 'Not Qualified', 'Cancelled'].includes(value)) return pill(value, 'is-bad');
            return pill(value, value === 'Not Started' ? '' : value === 'In Process' ? 'is-info' : 'is-wait');
        };
        const tones = { 'Overdue': 'is-bad', 'Due This Week': 'is-wait', 'Due Next 14 Days': 'is-info' };
        const cells = {
            action_status: pill(r.action_status, tones[r.action_status]),
            // An old task is a row of the Subsidiary Company, so it has no page of its own.
            task_id: r.is_task ? `<a href="/app/task/${encodeURIComponent(r.task_id)}">${esc(r.task_id)}</a>` : text(r.task_id),
            client: r.client === '-' ? text('') : `<a href="/app/customer/${encodeURIComponent(r.client)}">${esc(r.client)}</a>`,
            stage: r.stage ? pill(r.stage) : text(''),
            pipeline: pill(r.pipeline),
            registration: status(r.registration),
            pq: status(r.pq),
            priority: r.priority ? pill(r.priority, r.priority === 'High' ? 'is-bad' : '') : text(''),
            days_to_due: r.days_to_due === '' ? text('') : String(r.days_to_due),
        };
        return '<tr>' + this.ACTION_COLUMNS.map((c) =>
            `<td class="${c.cls || ''}">${cells[c.key] !== undefined ? cells[c.key] : text(r[c.key])}</td>`).join('') + '</tr>';
    }

    update_table_pagination(total, label) {
        var total_pages = Math.ceil(total / this.page_length) || 1;
        this.current_page = Math.min(Math.max(1, this.current_page), total_pages);
        $('#amb-records-count').text(total + ' ' + label);
        $('#amb-page-info').text('Page ' + this.current_page + '/' + total_pages);
        $('#amb-page-prev').prop('disabled', this.current_page === 1);
        $('#amb-page-next').prop('disabled', this.current_page === total_pages);
    }

    /* -------------------------------------------------------------
       Load Query Report for Tabs 2 & 3
    ------------------------------------------------------------- */
    get_report_filters(report_name) {
        var f = this.get_filter_values();
        var rf = {};
        if (report_name === 'Business Request Insights') {
            // Field name mapping: subsidairy_company (with typo) is the actual ERPNext field
            if (f.customer) rf.customer = f.customer;
            if (f.subsidiary_company) rf.subsidairy_company = f.subsidiary_company;
            if (f.client_category) rf.request_category = f.client_category;
            if (f.priority) rf.priority = f.priority;
            // Every request has a Request Date. Most have no Plan Start Date.
            if (f.from_date) rf.request_from = f.from_date;
            if (f.to_date) rf.request_to = f.to_date;
            if (f.activity_month && f.activity_month !== 'All') rf.activity_month = f.activity_month;
            return rf;
        }
        if (report_name === 'Registration and Qualification') {
            // Always supply period_type and year so the report returns data
            rf.period_type = 'Yearly';
            rf.year = new Date().getFullYear();
            // The cards count all years, so the tab lists all of them too.
            rf.all_years = 1;
            ['assigned_to', 'priority', 'client_scope', 'activity_month', 'from_date', 'to_date'].forEach(function(key) {
                if (f[key]) rf[key] = f[key];
            });
            if (f.subsidiary_company) rf.subsidiary_company = f.subsidiary_company;
            if (f.customer) rf.customer = f.customer;
            if (f.client_category) rf.client_category = f.client_category;
            if (f.opportunity_stage) rf.opportunity_stage = f.opportunity_stage;
            if (f.registration_status) rf.registration_status = f.registration_status;
            if (f.pq_status) rf.pq_status = f.pq_status;
            return rf;
        }
        return f;
    }

    load_query_report(report_name, container_id) {
        var me = this;
        // The same report with the same filters can be asked for twice in a row
        // (filter change plus dashboard callback). Skip the duplicate while one is running.
        var report_filters = me.get_report_filters(report_name);
        var request_key = report_name + '|' + JSON.stringify(report_filters);
        if (this._report_inflight_key === request_key) return;
        this._report_inflight_key = request_key;
        var request_seq = ++this._report_request_seq;
        this.active_report = null;
        this.current_page = 1;
        this.update_table_pagination(0, 'report records');
        $(container_id).html('<div class="bdu-empty">Loading...</div>');

        var report_call = frappe.call({
            method: 'frappe.desk.query_report.run',
            args: { report_name: report_name, filters: report_filters },
            callback: function(r) {
                if (request_seq !== me._report_request_seq ||
                    (report_name === 'Registration and Qualification' && me.active_tab !== 'registration_qualification') ||
                    (report_name === 'Business Request Insights' && me.active_tab !== 'business_request_insights')) return;

                var cols = [];
                var rows = [];
                if (r && r.message) {
                    cols = r.message.columns || [];
                    // Filter out subtotal/total rows (arrays with empty first cell)
                    rows = (r.message.result || []).filter(function(row) {
                        if (Array.isArray(row)) return row[0] !== '' && row[0] !== null && row[0] !== undefined;
                        return true;
                    });
                }

                me.active_report = { type: report_name, rows: rows, cols: cols };
                me.current_page = 1;
                me.render_query_report_table();
            }
        });
        if (report_call && report_call.always) {
            report_call.always(function() {
                if (me._report_inflight_key === request_key) me._report_inflight_key = null;
            });
        }
    }

    render_query_report_table() {
        var report = this.active_report || { rows: [], cols: [] };
        var rows = report.rows;
        var cols = report.cols;
        this.update_table_pagination(rows.length, 'report records');

        var start = (this.current_page - 1) * this.page_length;
        var page_rows = rows.slice(start, start + this.page_length);
        if (!rows.length) {
            $('#amb-tab-content-area').html('<div class="bdu-empty">No records for these filters.</div>');
            return;
        }
        $('#amb-tab-content-area').html(`
            <table class="bdu-table">
                <thead><tr>${cols.map((c) => `<th>${crm_customization.amb_esc(c.label || c.fieldname)}</th>`).join('')}</tr></thead>
                <tbody>${page_rows.map((row) =>
                    `<tr>${cols.map((c) => `<td>${this.report_cell_html(row, c)}</td>`).join('')}</tr>`).join('')}</tbody>
            </table>`);
    }

    report_cell_html(row, col) {
        const esc = crm_customization.amb_esc;
        const value = row[col.fieldname];
        if (col.fieldtype === 'Check') return value ? '<span class="bdu-pill is-good">Yes</span>' : '<span class="bdu-none">-</span>';
        if (value === null || value === undefined || value === '') return '<span class="bdu-none">-</span>';
        if (col.fieldtype === 'Date') return esc(frappe.datetime.str_to_user(value));
        if (col.fieldtype === 'Datetime') return esc(frappe.datetime.str_to_user(String(value).split(' ')[0]));
        if (col.fieldname === 'task_id' && row.is_task) return `<a href="/app/task/${encodeURIComponent(value)}">${esc(value)}</a>`;
        if (col.fieldtype === 'Link' && col.options && col.fieldname !== 'request_category') {
            return `<a href="${esc(frappe.utils.get_form_link(col.options, String(value)))}">${esc(value)}</a>`;
        }
        return esc(value);
    }

    /* -------------------------------------------------------------
       Performance Charts
    ------------------------------------------------------------- */
    render_bd_pipeline_chart(pipeline_data) {
        if (!pipeline_data || !pipeline_data.categories) return;
        var container = document.getElementById('amb-chart-pipeline-container');
        if (!container) return;

        var categories = pipeline_data.categories;
        var values = pipeline_data.values || [];
        var maxVal = Math.max.apply(null, values.concat([1]));

        var html = '<div class="bdu-bars">';
        categories.forEach((cat, idx) => {
            var val = values[idx] || 0;
            html += `
                <div class="bdu-bar">
                    <span class="bdu-bar-name">${cat}</span>
                    <span class="bdu-bar-track"><span style="width:${(val / maxVal) * 100}%; background:${this.PIPELINE_COLORS[idx]}"></span></span>
                    <span class="bdu-bar-value">${val}</span>
                </div>`;
        });
        html += '</div>';

        $(container).html(html);
    }

    render_bd_pipeline_table(pipeline_data) {
        if (!pipeline_data) return;
        var html = `<table class="bdu-table"><thead><tr><th>Stage</th><th>Count</th></tr></thead><tbody>`;
        pipeline_data.categories.forEach((cat, idx) => {
            html += `<tr><td>${cat}</td><td><b>${pipeline_data.values[idx]}</b></td></tr>`;
        });
        html += `</tbody></table>`;
        $('#amb-table-pipeline').html(html);
    }

    render_reg_vs_pq_chart(reg_vs_pq_data) {
        if (!reg_vs_pq_data) return;
        var ctx = document.getElementById('amb-chart-reg-vs-pq');
        if (!ctx) return;
        if (this.charts.reg_vs_pq) this.charts.reg_vs_pq.destroy();

        var reg_vals = reg_vs_pq_data.registration || [];
        var pq_vals = reg_vs_pq_data.pq || [];
        var max_val = Math.max.apply(null, reg_vals.concat(pq_vals).concat([10]));

        const color = crm_customization.bdu_color;
        const ticks = { color: color('--cc-muted'), font: { size: 11 } };
        this.charts.reg_vs_pq = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: reg_vs_pq_data.categories,
                datasets: [
                    { label: 'Registration', data: reg_vals, backgroundColor: color('--stage-registration'), borderRadius: 4, barPercentage: 0.8, categoryPercentage: 0.7 },
                    { label: 'PQ', data: pq_vals, backgroundColor: color('--stage-pq'), borderRadius: 4, barPercentage: 0.8, categoryPercentage: 0.7 }
                ]
            },
            plugins: [crm_customization.LEGEND_MARGIN_PLUGIN, crm_customization.BAR_VALUE_PLUGIN],
            options: {
                responsive: true,
                maintainAspectRatio: false,
                layout: { padding: { top: 8, bottom: 4, left: 4, right: 8 } },
                plugins: {
                    legend: {
                        position: 'top',
                        align: 'start',
                        labels: { ...crm_customization.LEGEND_LABELS, color: color('--cc-muted') }
                    }
                },
                scales: {
                    x: { grid: { display: false }, border: { color: color('--cc-line-strong') }, ticks },
                    y: {
                        grid: { color: color('--cc-line') }, border: { display: false }, ticks: { ...ticks, precision: 0 },
                        suggestedMax: Math.ceil(max_val * 1.18)
                    }
                }
            }
        });
    }

    render_reg_vs_pq_table(reg_vs_pq_data) {
        if (!reg_vs_pq_data) return;
        var html = `<table class="bdu-table"><thead><tr><th>Status</th><th>Registration</th><th>PQ</th></tr></thead><tbody>`;
        reg_vs_pq_data.categories.forEach((cat, idx) => {
            html += `<tr><td>${cat}</td><td><b>${reg_vs_pq_data.registration[idx]}</b></td><td><b>${reg_vs_pq_data.pq[idx]}</b></td></tr>`;
        });
        html += `</tbody></table>`;
        $('#amb-table-reg-vs-pq').html(html);
    }

    render_management_attention_chart(attn_data) {
        if (!attn_data) return;
        var ctx = document.getElementById('amb-chart-attention');
        if (!ctx) return;
        if (this.charts.attention) this.charts.attention.destroy();

        var values = this.attention_values(attn_data);

        this.charts.attention = new Chart(ctx, {
            type: 'doughnut',
            data: { labels: this.ATTENTION_LABELS, datasets: [{ data: values, backgroundColor: this.ATTENTION_COLORS, borderWidth: 2, borderColor: crm_customization.bdu_color('--cc-surface') }] },
            options: { responsive: true, maintainAspectRatio: false, cutout: '70%', plugins: { legend: { display: false } } }
        });
    }

    attention_values(attn_data) {
        return [
            attn_data.overdue_actions || 0,
            attn_data.due_next_14 || 0,
            attn_data.high_priority || 0,
            attn_data.stale_followup || 0
        ];
    }

    render_management_attention_legend(attn_data) {
        if (!attn_data) return;
        var values = this.attention_values(attn_data);
        var labels = this.ATTENTION_LABELS;
        var colors = this.ATTENTION_COLORS;

        $('#amb-signals-total').text(attn_data.total_signals || 0);

        var legend_html = '';
        labels.forEach((lbl, idx) => {
            legend_html += `<div class="amb-legend-item"><i style="background:${colors[idx]}"></i><span>${lbl}</span><b>${values[idx]}</b></div>`;
        });
        $('#amb-attention-legend-list').html(legend_html);

        var html = `<table class="bdu-table"><thead><tr><th>Signal</th><th>Count</th></tr></thead><tbody>`;
        labels.forEach((lbl, idx) => {
            html += `<tr><td>${lbl}</td><td><b>${values[idx]}</b></td></tr>`;
        });
        html += `</tbody></table>`;
        $('#amb-table-attention').html(html);
    }

    render_monthly_progress_chart(prog_data) {
        if (!prog_data) return;
        var ctx = document.getElementById('amb-chart-progress');
        if (!ctx) return;
        if (this.charts.progress) this.charts.progress.destroy();

        const color = crm_customization.bdu_color;
        const line = (label, data, tone) => ({
            label, data, borderColor: color(tone), backgroundColor: color(tone), borderWidth: 2, pointRadius: 3,
            // A straight line: a curve would go below zero between two months.
            tension: 0,
        });
        const ticks = { color: color('--cc-muted'), font: { size: 11 } };
        this.charts.progress = new Chart(ctx, {
            type: 'line',
            data: {
                labels: prog_data.months,
                datasets: [
                    line('Registration approved', prog_data.reg_approved, '--stage-registration'),
                    line('PQ approved', prog_data.pq_approved, '--stage-pq'),
                    line('RFQ received', prog_data.rfq_received, '--stage-rfq')
                ]
            },
            plugins: [crm_customization.LEGEND_MARGIN_PLUGIN],
            options: {
                responsive: true,
                maintainAspectRatio: false,
                layout: { padding: { top: 0, bottom: 4 } },
                plugins: {
                    legend: {
                        position: 'top',
                        align: 'start',
                        labels: { ...crm_customization.LEGEND_LABELS, color: color('--cc-muted') }
                    }
                },
                scales: {
                    x: { grid: { display: false }, border: { color: color('--cc-line-strong') }, ticks },
                    y: { beginAtZero: true, grid: { color: color('--cc-line') }, border: { display: false }, ticks: { ...ticks, precision: 0 } }
                }
            }
        });
    }

    render_monthly_progress_table(prog_data) {
        if (!prog_data) return;
        var html = `<table class="bdu-table"><thead><tr><th>Month</th><th>Registration Approved</th><th>PQ Approved</th><th>RFQ Received</th></tr></thead><tbody>`;
        prog_data.months.forEach((m, idx) => {
            html += `<tr><td>${m}</td><td><b>${prog_data.reg_approved[idx]}</b></td><td><b>${prog_data.pq_approved[idx]}</b></td><td><b>${prog_data.rfq_received[idx]}</b></td></tr>`;
        });
        html += `</tbody></table>`;
        $('#amb-table-progress').html(html);
    }

    bind_events() {
        var me = this;

        $('#amb-apply-filters').on('click', function() {
            me.current_page = 1;
            // Reload dashboard KPIs and charts; also reload whichever report tab is open
            me.load_dashboard_data();
        });

        $('#amb-reset-filters').on('click', () => me.filter_bar.reset());
        $('#amb-refresh').on('click', () => me.load_dashboard_data());

        $(this.page.main).on('click', '[data-show]', (e) => me.show_list($(e.currentTarget).data('show')));
        $('#amb-action-filter button').on('click', () => {
            me.action_filter = '';
            $('#amb-action-filter').hide();
            me.open_tab('priority_actions');
        });
        $(document).on('click', '.amb-tab-btn', function() {
            me.action_filter = '';
            $('#amb-action-filter').hide();
            me.open_tab($(this).data('tab'));
        });

        // Pagination
        // Keep charts sized correctly when the layout changes
        $(window).on('resize', () => {
            Object.keys(me.charts).forEach(function(key) {
                if (me.charts[key]) me.charts[key].resize();
            });
        });

        $('#amb-page-prev').on('click', function() {
            if (me.current_page > 1) {
                me.current_page--;
                if (me.active_tab === 'priority_actions') me.render_priority_actions_table(me.all_priority_records);
                else me.render_query_report_table();
            }
        });

        $('#amb-page-next').on('click', function() {
            var total = me.active_tab === 'priority_actions'
                ? (me.all_priority_records || []).length
                : ((me.active_report && me.active_report.rows) || []).length;
            var max_pages = Math.ceil(total / me.page_length) || 1;
            if (me.current_page < max_pages) {
                me.current_page++;
                if (me.active_tab === 'priority_actions') me.render_priority_actions_table(me.all_priority_records);
                else me.render_query_report_table();
            }
        });

        // Download CSV
        $('#amb-download-csv').on('click', function() {
            if (me.active_tab === 'priority_actions') {
                var records = me.all_priority_records || [];
                if (!records.length) return;
                var csv_line = (values) => values.map(crm_customization.amb_csv_cell).join(',') + '\n';
                var csv = csv_line(me.ACTION_COLUMNS.map((c) => c.label));
                records.forEach((r) => { csv += csv_line(me.ACTION_COLUMNS.map((c) => r[c.key])); });
                var blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
                var link = document.createElement('a');
                link.href = URL.createObjectURL(blob);
                link.download = 'Priority_Actions.csv';
                link.click();
                return;
            }
            var ar = me.active_report || {};
            var rows = ar.rows || [];
            var cols = ar.cols || [];
            if (!rows.length) return;
            var headers = [];
            cols.forEach(function(c) {
                headers.push(typeof c === 'object' ? (c.label || c.fieldname || '') : c);
            });
            var csvLines = [headers.map(crm_customization.amb_csv_cell).join(',')];
            rows.forEach(function(row) {
                var line = cols.map(function(c) {
                    var key = typeof c === 'object' ? c.fieldname : c;
                    var val = (row && row[key] !== undefined && row[key] !== null) ? row[key] : (Array.isArray(row) ? row[cols.indexOf(c)] : '');
                    return crm_customization.amb_csv_cell(val);
                });
                csvLines.push(line.join(','));
            });
            var blob2 = new Blob([csvLines.join('\n') + '\n'], { type: 'text/csv;charset=utf-8;' });
            var link2 = document.createElement('a');
            link2.href = URL.createObjectURL(blob2);
            var fname = ar.type ? ar.type.replace(/ /g, '_') : 'Report';
            link2.download = fname + '.csv';
            link2.click();
        });

        // Toggle Chart / Table View inside each chart box
        $(document).on('click', '.amb-btn-chart', function() {
            var $box = $(this).closest('.amb-chart-box');
            $box.find('.amb-box-btn').removeClass('active');
            $(this).addClass('active');
            $box.find('.amb-view-table').hide().removeClass('active');
            $box.find('.amb-view-chart')
                .addClass('active')
                .css('display', '');
            // canvas was hidden while in table view -> force a resize
            Object.keys(me.charts).forEach(function(key) {
                if (me.charts[key]) me.charts[key].resize();
            });
        });

        $(document).on('click', '.amb-btn-table', function() {
            var $box = $(this).closest('.amb-chart-box');
            $box.find('.amb-box-btn').removeClass('active');
            $(this).addClass('active');
            $box.find('.amb-view-chart').hide().removeClass('active');
            $box.find('.amb-view-table').addClass('active').css('display', 'flex');
        });

        // Download image for whichever view is currently active in the box
        $(document).on('click', '.amb-box-download', function() {
            var $box = $(this).closest('.amb-chart-box');
            var box_name = $box.data('box');
            var title = $box.find('.amb-box-title').text().trim() || box_name;

            var $table = $box.find('.amb-view-table');
            var table_active = $table.hasClass('active')
                || ($table.is(':visible') && $table.find('table').length > 0);

            if (table_active) {
                me.download_table_image($table, title);
                return;
            }

            var chart = me.charts[box_name];
            if (!chart) {
                // Owner Performance / Data Completeness have no Chart.js instance
                me.download_box_as_image($box, box_name, title);
                return;
            }
            me.download_chart_image(chart, title, box_name);
        });
    }

    /* -------------------------------------------------------------
       Export helpers
       The canvas is transparent, so toBase64Image() produces a PNG
       whose alpha shows as a grey/white checkerboard in image viewers.
       Compose onto an opaque white canvas (and scale up) instead.
    ------------------------------------------------------------- */
    download_chart_image(chart, file_name, box_name) {
        try {
            var source = chart.canvas;
            var width = chart.width || source.width;
            var height = chart.height || source.height;
            if (!width || !height) {
                // chart is hidden (Table view active) -> restore, export, re-hide
                chart.resize();
                width = chart.width || source.width;
                height = chart.height || source.height;
            }

            var scale = 2;
            var out = document.createElement('canvas');

            // The attention doughnut keeps its legend and centre total in
            // sibling DOM nodes, so they must be painted onto the export.
            if (box_name === 'attention') {
                this.render_attention_to_canvas(chart, out, width, height, scale);
            } else {
                out.width = Math.round(width * scale);
                out.height = Math.round(height * scale);
                var ctx = out.getContext('2d');
                // The chart was drawn for the current theme, so its text needs that background.
                ctx.fillStyle = crm_customization.bdu_color('--cc-surface');
                ctx.fillRect(0, 0, out.width, out.height);
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(source, 0, 0, out.width, out.height);
            }

            this.save_canvas(out, file_name + '.png');
        } catch (e) {
            console.error('ALESSA dashboard: chart export failed', e);
            // last resort - plain base64 export
            this.save_canvas(null, file_name + '.png', chart.toBase64Image());
        }
    }

    /* -------------------------------------------------------------
       Compose the Management Attention box into one image:
       title, doughnut with its centre total, and a labelled legend
       carrying both counts and percentages.
    ------------------------------------------------------------- */
    render_attention_to_canvas(chart, out, chart_width, chart_height, scale) {
        var data = (this.dashboard_data || {}).management_attention;
        var values = this.attention_values(data || {});
        var labels = this.ATTENTION_LABELS;
        var colors = this.ATTENTION_COLORS;
        var total = (data && data.total_signals) || values.reduce(function(a, b) { return a + b; }, 0);

        var title_height = 40;
        var pad = 18;
        var legend_gap = 24;
        var legend_width = 300;
        var row_height = 30;
        var legend_height = labels.length * row_height + 46;

        // chart + gap + legend, with padding on BOTH sides, otherwise the
        // right-most column (Share) is drawn past the canvas edge and clipped
        var width = pad + chart_width + legend_gap + legend_width + pad;
        var height = Math.max(chart_height, legend_height) + title_height + pad * 2;

        out.width = Math.round(width * scale);
        out.height = Math.round(height * scale);

        var ctx = out.getContext('2d');
        ctx.scale(scale, scale);
        ctx.textBaseline = 'middle';

        // opaque white background
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);

        var font = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

        // title
        ctx.fillStyle = '#0f172a';
        ctx.font = '600 15px ' + font;
        ctx.textAlign = 'left';
        ctx.fillText('Management Attention', pad, pad + title_height / 2);

        // doughnut on the left
        var donut_y = pad + title_height;
        ctx.drawImage(chart.canvas, pad, donut_y, chart_width, chart_height);

        // centre total (mirrors the on-screen overlay)
        var cx = pad + chart_width / 2;
        var cy = donut_y + chart_height / 2;
        ctx.textAlign = 'center';
        ctx.fillStyle = '#0f172a';
        ctx.font = '800 26px ' + font;
        ctx.fillText(String(total), cx, cy - 7);
        ctx.fillStyle = '#64748b';
        ctx.font = '700 9px ' + font;
        ctx.fillText('SIGNALS', cx, cy + 14);

        // legend on the right
        var lx = pad + chart_width + legend_gap;
        var ly = donut_y + Math.max((chart_height - legend_height) / 2, 0) + 6;

        // explicit column anchors, all inside the canvas
        var label_x = lx + 20;
        var count_x = lx + legend_width - 84;   // right aligned
        var share_x = lx + legend_width;         // right aligned

        ctx.font = '600 11px ' + font;
        ctx.fillStyle = '#475569';
        ctx.textAlign = 'left';
        ctx.fillText('SIGNAL', label_x, ly);
        ctx.textAlign = 'right';
        ctx.fillText('COUNT', count_x, ly);
        ctx.fillText('SHARE', share_x, ly);

        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(lx, ly + 12);
        ctx.lineTo(share_x, ly + 12);
        ctx.stroke();

        labels.forEach(function(label, idx) {
            var y = ly + 32 + idx * row_height;
            var value = values[idx];
            var pct = total ? ((value / total) * 100).toFixed(1) : '0.0';

            // colour dot
            ctx.fillStyle = colors[idx];
            ctx.beginPath();
            ctx.arc(lx + 6, y, 5, 0, Math.PI * 2);
            ctx.fill();

            // label
            ctx.textAlign = 'left';
            ctx.fillStyle = '#334155';
            ctx.font = '400 12px ' + font;
            ctx.fillText(this.truncate(ctx, label, count_x - label_x - 24), label_x, y);

            // count
            ctx.textAlign = 'right';
            ctx.fillStyle = '#0f172a';
            ctx.font = '700 12px ' + font;
            ctx.fillText(String(value), count_x, y);

            // share
            ctx.fillStyle = '#64748b';
            ctx.font = '400 11px ' + font;
            ctx.fillText(pct + '%', share_x, y);
        }, this);

        // subtle divider between chart and legend
        ctx.strokeStyle = '#f1f5f9';
        ctx.beginPath();
        ctx.moveTo(pad + chart_width + legend_gap / 2, donut_y);
        ctx.lineTo(pad + chart_width + legend_gap / 2, donut_y + height - title_height - pad * 2);
        ctx.stroke();
    }

    /* -------------------------------------------------------------
       Owner Performance and Data Completeness are plain HTML bar
       lists with no Chart.js canvas, so they are painted directly
       onto a canvas instead of relying on html2canvas.
    ------------------------------------------------------------- */
    download_box_as_image($box, box_name, title) {
        if (box_name === 'pipeline') {
            this.download_bd_pipeline_image(title);
            return;
        }
        if (box_name === 'owner_perf') {
            this.download_owner_performance_image(title);
            return;
        }
        if (box_name === 'data_completeness') {
            this.download_data_completeness_image(title);
            return;
        }
        frappe.msgprint({
            title: __('Export unavailable'),
            message: __('This view cannot be exported as an image.'),
            indicator: 'orange'
        });
    }

    download_bd_pipeline_image(title) {
        var data = (this.dashboard_data || {}).pipeline;
        if (!data || !data.categories || !data.categories.length) {
            frappe.msgprint({ title: __('Nothing to export'), message: __('No pipeline data available.'), indicator: 'orange' });
            return;
        }

        var categories = data.categories;
        var values = data.values || [];
        var maxVal = Math.max.apply(null, values.concat([1]));
        var colors = this.PIPELINE_COLORS;

        var scale = 2;
        var pad = 20;
        var title_height = 40;
        var row_height = 32;
        var bar_height = 10;
        var name_width = 140;
        var value_width = 40;
        var bar_width = 420;

        var width = pad * 2 + name_width + bar_width + value_width + 24;
        var height = pad * 2 + title_height + row_height * categories.length + 10;

        var canvas = document.createElement('canvas');
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);

        var ctx = canvas.getContext('2d');
        ctx.scale(scale, scale);
        ctx.textBaseline = 'middle';

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);

        var font = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

        ctx.fillStyle = '#0f172a';
        ctx.font = '600 15px ' + font;
        ctx.textAlign = 'left';
        ctx.fillText(title, pad, pad + title_height / 2);

        var top = pad + title_height;
        var track_x = pad + name_width;
        var track_y_offset = (row_height - bar_height) / 2;

        categories.forEach(function(cat, idx) {
            var val = values[idx] || 0;
            var pct = Math.min((val / maxVal) * 100, 100);
            var color = colors[idx % colors.length];
            var y = top + idx * row_height;
            var bar_y = y + track_y_offset;

            // dot
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.arc(pad + 5, y + row_height / 2, 4, 0, Math.PI * 2);
            ctx.fill();

            // label
            ctx.fillStyle = '#1e293b';
            ctx.font = '600 12px ' + font;
            ctx.textAlign = 'left';
            ctx.fillText(this.truncate(ctx, cat, name_width - 24), pad + 16, y + row_height / 2);

            // track
            ctx.fillStyle = '#f1f5f9';
            this.round_rect(ctx, track_x, bar_y, bar_width, bar_height, 5);
            ctx.fill();

            // fill
            if (pct > 0) {
                ctx.fillStyle = color;
                var w = Math.max(bar_width * pct / 100, 4);
                this.round_rect(ctx, track_x, bar_y, w, bar_height, 5);
                ctx.fill();
            }

            // value
            ctx.fillStyle = '#0f172a';
            ctx.font = '700 12px ' + font;
            ctx.textAlign = 'right';
            ctx.fillText(String(val), track_x + bar_width + value_width, y + row_height / 2);
        }, this);

        this.save_canvas(canvas, title + '.png');
    }

    download_owner_performance_image(title) {
        var data = (this.dashboard_data || {}).owner_performance || [];
        if (!data.length) {
            frappe.msgprint({ title: __('Nothing to export'), message: __('No owner data available.'), indicator: 'orange' });
            return;
        }

        var scale = 2;
        var pad = 20;
        var title_height = 40;
        var legend_height = 34;
        var name_width = 150;
        var value_width = 46;
        var row_height = 30;
        var bar_height = 10;

        var bar_width = 420;
        var width = pad * 2 + name_width + bar_width + value_width + 24;
        var height = pad * 2 + title_height + legend_height + row_height * data.length + 14;

        var canvas = document.createElement('canvas');
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);

        var ctx = canvas.getContext('2d');
        ctx.scale(scale, scale);
        ctx.textBaseline = 'middle';

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);

        var font = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

        ctx.fillStyle = '#0f172a';
        ctx.font = '600 15px ' + font;
        ctx.textAlign = 'left';
        ctx.fillText(title, pad, pad + title_height / 2);

        // legend row, mirroring the on-screen swatches
        var legend = [
            { label: 'Assigned', color: '#cbd5e1' },
            { label: 'Reg Completed', color: '#2563eb' },
            { label: 'PQ Completed', color: '#f59e0b' },
            { label: 'Overdue', color: '#ef4444' }
        ];
        var lx = pad;
        var ly = pad + title_height + legend_height / 2;
        ctx.font = '600 11px ' + font;
        legend.forEach(function(item) {
            ctx.fillStyle = item.color;
            ctx.beginPath();
            ctx.arc(lx + 5, ly, 5, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#475569';
            ctx.textAlign = 'left';
            ctx.fillText(item.label, lx + 16, ly);
            lx += 24 + ctx.measureText(item.label).width;
        });

        var top = pad + title_height + legend_height;
        var track_x = pad + name_width;
        var track_y_offset = (row_height - bar_height) / 2;

        data.forEach(function(o, idx) {
            var assigned = o.assigned || 0;
            var reg = o.reg_completed || 0;
            var pq = o.pq_completed || 0;
            var overdue = o.overdue || 0;

            var reg_pct = assigned ? Math.min((reg / assigned) * 100, 100) : 0;
            var pq_pct = assigned ? Math.min((pq / assigned) * 100, 100 - reg_pct) : 0;
            var overdue_pct = assigned ? Math.min((overdue / assigned) * 100, 99) : 0;

            var y = top + idx * row_height;
            var bar_y = y + track_y_offset;

            // owner name
            ctx.fillStyle = '#1e293b';
            ctx.font = '600 12px ' + font;
            ctx.textAlign = 'left';
            ctx.fillText(this.truncate(ctx, o.name, name_width - 16), pad, y + row_height / 2);

            // track
            ctx.fillStyle = '#cbd5e1';
            this.round_rect(ctx, track_x, bar_y, bar_width, bar_height, 4);
            ctx.fill();

            // reg segment
            if (reg_pct > 0) {
                ctx.fillStyle = '#2563eb';
                var w = bar_width * reg_pct / 100;
                this.round_rect(ctx, track_x, bar_y, Math.max(w, 3), bar_height, 4);
                ctx.fill();
            }

            // pq segment continues after reg
            if (pq_pct > 0) {
                ctx.fillStyle = '#f59e0b';
                var w2 = bar_width * pq_pct / 100;
                this.round_rect(ctx, track_x + bar_width * reg_pct / 100, bar_y, Math.max(w2, 3), bar_height, 0);
                ctx.fill();
            }

            // overdue marker
            if (overdue > 0) {
                ctx.fillStyle = '#ef4444';
                var mx = track_x + bar_width * overdue_pct / 100;
                ctx.fillRect(Math.round(mx) - 1, bar_y - 2, 3, bar_height + 4);
            }

            // assigned total
            ctx.fillStyle = '#0f172a';
            ctx.font = '700 12px ' + font;
            ctx.textAlign = 'right';
            ctx.fillText(String(assigned), track_x + bar_width + value_width, y + row_height / 2);
        }, this);

        this.save_canvas(canvas, title + '.png');
    }

    download_data_completeness_image(title) {
        var data = (this.dashboard_data || {}).data_completeness || {};
        var fields = data.fields || [];
        if (!fields.length) {
            frappe.msgprint({ title: __('Nothing to export'), message: __('No completeness data available.'), indicator: 'orange' });
            return;
        }

        var scale = 2;
        var pad = 20;
        var title_height = 40;
        var head_height = 30;
        var row_height = 34;
        var bar_height = 10;
        var name_width = 190;
        var bar_width = 420;

        var width = pad * 2 + name_width + bar_width + 90;
        var height = pad * 2 + title_height + head_height + row_height * fields.length + 14;

        var canvas = document.createElement('canvas');
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);

        var ctx = canvas.getContext('2d');
        ctx.scale(scale, scale);
        ctx.textBaseline = 'middle';

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);

        var font = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

        ctx.fillStyle = '#0f172a';
        ctx.font = '600 15px ' + font;
        ctx.textAlign = 'left';
        ctx.fillText(title, pad, pad + title_height / 2);

        var top = pad + title_height;
        var track_x = pad + name_width;

        // header row
        ctx.fillStyle = '#f1f5f9';
        ctx.fillRect(pad, top, name_width + bar_width + 80, head_height);
        ctx.fillStyle = '#334155';
        ctx.font = '600 11px ' + font;
        ctx.fillText('FIELD', pad + 10, top + head_height / 2);
        ctx.textAlign = 'right';
        ctx.fillText('COMPLETENESS', pad + name_width + bar_width + 70, top + head_height / 2);

        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 1;
        ctx.strokeRect(pad + 0.5, top + 0.5, name_width + bar_width + 80 - 1, head_height + row_height * fields.length - 1);

        fields.forEach(function(f, idx) {
            var y = top + head_height + idx * row_height;
            var bar_y = y + (row_height - bar_height) / 2 - 4;
            var pct = f.percentage || 0;
            var color = f.color || '#2563eb';

            if (idx % 2 === 1) {
                ctx.fillStyle = '#f8fafc';
                ctx.fillRect(pad, y, name_width + bar_width + 80, row_height);
            }

            // field name
            ctx.fillStyle = '#1e293b';
            ctx.font = '600 12px ' + font;
            ctx.textAlign = 'left';
            ctx.fillText(this.truncate(ctx, f.field, name_width - 24), pad + 10, y + row_height / 2 - 6);

            // missing count
            ctx.fillStyle = '#64748b';
            ctx.font = '400 10px ' + font;
            ctx.fillText((f.missing || 0) + ' missing', pad + 10, y + row_height / 2 + 9);

            // track + fill
            ctx.fillStyle = '#e2e8f0';
            this.round_rect(ctx, track_x, bar_y, bar_width, bar_height, 4);
            ctx.fill();

            ctx.fillStyle = color;
            this.round_rect(ctx, track_x, bar_y, Math.max(bar_width * pct / 100, 3), bar_height, 4);
            ctx.fill();

            // percentage
            ctx.fillStyle = '#0f172a';
            ctx.font = '700 12px ' + font;
            ctx.textAlign = 'right';
            ctx.fillText(pct + '%', pad + name_width + bar_width + 70, y + row_height / 2);

            ctx.strokeStyle = '#e2e8f0';
            ctx.beginPath();
            ctx.moveTo(pad, y + row_height - 0.5);
            ctx.lineTo(pad + name_width + bar_width + 80, y + row_height - 0.5);
            ctx.stroke();
        }, this);

        this.save_canvas(canvas, title + '.png');
    }

    /* Rounded rectangle path; radius 0 gives square corners for stacked segments */
    round_rect(ctx, x, y, w, h, r) {
        var radius = Math.min(r, h / 2, w / 2);
        ctx.beginPath();
        ctx.moveTo(x + radius, y);
        ctx.lineTo(x + w - radius, y);
        ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
        ctx.lineTo(x + w, y + h - radius);
        ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
        ctx.lineTo(x + radius, y + h);
        ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
        ctx.lineTo(x, y + radius);
        ctx.quadraticCurveTo(x, y, x + radius, y);
        ctx.closePath();
    }

    /* -------------------------------------------------------------
       Export the Table view of a box as a PNG.
       The table is drawn directly onto a canvas rather than rasterised
       from the DOM, so it works without html2canvas and keeps the
       header row / borders / text crisp at 2x scale.
    ------------------------------------------------------------- */
    download_table_image($table, title) {
        var $el = $table.find('table').first();
        if (!$el.length) {
            frappe.msgprint({
                title: __('Nothing to export'),
                message: __('This table has no rows yet.'),
                indicator: 'orange'
            });
            return;
        }

        var headers = [];
        $el.find('thead th').each(function() { headers.push($(this).text().trim()); });

        var rows = [];
        $el.find('tbody tr').each(function() {
            var row = [];
            $(this).find('td').each(function() { row.push($(this).text().trim()); });
            if (row.length) rows.push(row);
        });

        if (!rows.length) {
            frappe.msgprint({
                title: __('Nothing to export'),
                message: __('This table has no rows yet.'),
                indicator: 'orange'
            });
            return;
        }

        this.render_table_to_canvas(headers, rows, title);
    }

    render_table_to_canvas(headers, rows, title) {
        var scale = 2;
        var cols = headers.length;
        var col_width = 150;
        var row_height = 32;
        var header_height = 38;
        var title_height = 46;
        var pad = 16;

        var width = pad * 2 + col_width * cols;
        var height = pad * 2 + title_height + header_height + row_height * rows.length;

        var canvas = document.createElement('canvas');
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);

        var ctx = canvas.getContext('2d');
        ctx.scale(scale, scale);
        ctx.textBaseline = 'middle';

        // opaque white background
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);

        // title
        ctx.fillStyle = '#0f172a';
        ctx.font = '600 15px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(title, pad, pad + title_height / 2);

        var top = pad + title_height;

        // header row
        ctx.fillStyle = '#f1f5f9';
        ctx.fillRect(pad, top, col_width * cols, header_height);
        ctx.fillStyle = '#334155';
        ctx.font = '600 12px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        headers.forEach(function(h, i) {
            ctx.fillText(this.truncate(ctx, h, col_width - pad), pad + i * col_width + 10, top + header_height / 2);
        }, this);

        // body rows
        ctx.font = '400 12px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        rows.forEach(function(row, r) {
            var y = top + header_height + r * row_height;

            if (r % 2 === 1) {
                ctx.fillStyle = '#f8fafc';
                ctx.fillRect(pad, y, col_width * cols, row_height);
            }

            ctx.fillStyle = '#1e293b';
            for (var i = 0; i < cols; i++) {
                var value = row[i] === undefined ? '' : row[i];
                ctx.fillText(this.truncate(ctx, value, col_width - pad), pad + i * col_width + 10, y + row_height / 2);
            }

            // horizontal rule
            ctx.strokeStyle = '#e2e8f0';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(pad, y + row_height - 0.5);
            ctx.lineTo(pad + col_width * cols, y + row_height - 0.5);
            ctx.stroke();
        }, this);

        // outer border + vertical separators
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 1;
        ctx.strokeRect(pad + 0.5, top + 0.5, col_width * cols - 1, header_height + row_height * rows.length - 1);

        ctx.beginPath();
        for (var c = 1; c < cols; c++) {
            var x = pad + c * col_width + 0.5;
            ctx.moveTo(x, top);
            ctx.lineTo(x, top + header_height + row_height * rows.length);
        }
        ctx.stroke();

        this.save_canvas(canvas, title + '.png');
    }

    truncate(ctx, text, max_width) {
        var value = String(text === undefined || text === null ? '' : text);
        if (ctx.measureText(value).width <= max_width) return value;
        var out = value;
        while (out.length > 1 && ctx.measureText(out + '...').width > max_width) {
            out = out.slice(0, -1);
        }
        return out + '...';
    }

    save_canvas(canvas, file_name, fallback_url) {
        var a = document.createElement('a');
        if (canvas) {
            a.href = canvas.toDataURL('image/png');
        } else {
            a.href = fallback_url;
        }
        a.download = file_name;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
    }
};
