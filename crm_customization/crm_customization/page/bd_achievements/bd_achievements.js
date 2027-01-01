// Copyright (c) 2026, Finbyz and contributors
// For license information, please see license.txt
frappe.provide('crm_customization');

{% include "crm_customization/crm_customization/page/bd_control_center/bd_cc_sections/theme_toggle.js" %}
{% include "crm_customization/crm_customization/page/bd_control_center/bd_cc_sections/bd_dashboard_ui.js" %}

frappe.pages['bd_achievements'].on_page_load = function(wrapper) {
    var page = frappe.ui.make_app_page({
        parent: wrapper,
        title: 'Business Development & Registration Executive Dashboard',
        single_column: true
    });

    // Load Chart.js from CDN if not already available, then boot the dashboard
    crm_customization.load_chartjs().then(() => {
        new crm_customization.BDAchievementsDashboard(page);
    });
};

crm_customization.load_chartjs = function() {
    return new Promise((resolve) => {
        if (window.Chart) { resolve(); return; }
        var script = document.createElement('script');
        // Pinned version with Subresource Integrity: the browser refuses the
        // file if the CDN serves anything other than these exact bytes.
        script.src = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js';
        script.integrity = 'sha384-e6nUZLBkQ86NJ6TVVKAeSaK8jWa3NhkYWZFomE39AvDbQWeie9PlQqM3pmYW5d1g';
        script.crossOrigin = 'anonymous';
        script.onload = resolve;
        script.onerror = () => {
            // Fallback to unpkg
            var s2 = document.createElement('script');
            s2.src = 'https://unpkg.com/chart.js@4.4.0/dist/chart.umd.js';
            s2.integrity = 'sha384-FcQlsUOd0TJjROrBxhJdUhXTUgNJQxTMcxZe6nHbaEfFL1zjQ+bq/uRoBQxb0KMo';
            s2.crossOrigin = 'anonymous';
            s2.onload = resolve;
            s2.onerror = resolve; // resolve anyway to avoid hanging
            document.head.appendChild(s2);
        };
        document.head.appendChild(script);
    });
};

var bda_chart_bg_plugin = {
    id: 'bdaChartBackground',
    beforeDraw(chart) {
        var bgCtx = chart.ctx;
        bgCtx.save();
        bgCtx.globalCompositeOperation = 'destination-over';
        bgCtx.fillStyle = '#ffffff';
        bgCtx.fillRect(0, 0, chart.width, chart.height);
        bgCtx.restore();
    }
};

crm_customization.BDAchievementsDashboard = class {
    constructor(page) {
        this.page = page;
        this.charts = {};

        this.configure_sections();
        crm_customization.add_bd_dashboard_styles();
        this.setup_page();
        this.setup_box_controls();
        this.filter_bar = new crm_customization.BDDashboardFilters($('#bda-filters'), () => this.load_dashboard_data());
        crm_customization.bdu_on_theme_change(() => this.render_charts());
        this.load_filter_options();
        this.load_dashboard_data();
    }

    configure_sections() {
        this._sectionData = {};
        this._sections = {
            trend: {
                title: 'Monthly Achievement Trend',
                headers: ['Month', 'Count'],
                row: (d) => [d.month, d.count],
                label: (d) => d.month,
                limit: null
            },
            sections: {
                title: 'Achievement Type Mix',
                headers: ['Section', 'Count'],
                row: (d) => [d.sections, d.count],
                label: (d) => d.sections,
                limit: 7
            },
            companies: {
                title: 'Top Companies',
                headers: ['Rank', 'Company', 'Count'],
                row: (d, i) => [i + 1, d.company, d.count],
                label: (d) => d.company,
                limit: 10
            },
            clients: {
                title: 'Top Clients',
                headers: ['Rank', 'Client', 'Count'],
                row: (d, i) => [i + 1, d.client, d.count],
                label: (d) => d.client,
                limit: 10
            },
            owners: {
                title: 'Achievements by Owner',
                headers: ['Rank', 'Owner', 'Count'],
                row: (d, i) => [i + 1, d.owner, d.count],
                label: (d) => d.owner,
                limit: 10
            },
            sectors: {
                title: 'Sectors',
                headers: ['Sector', 'Count'],
                row: (d) => [d.sector, d.count],
                label: (d) => d.sector,
                limit: null
            },
            quarter: {
                title: 'Quarter View',
                headers: ['Quarter', 'Count'],
                row: (d) => [d.quarter, d.count],
                label: (d) => d.quarter,
                limit: null
            }
        };
    }

    setup_page() {
        const field = (id, label, input) => `
            <div class="bdu-field"><label for="bda-filter-${id}">${label}</label>${input}</div>`;
        const select = (id, label, options) =>
            field(id, label, `<select id="bda-filter-${id}"><option value="">All</option>${options || ''}</select>`);
        const date = (id, label) => field(id, label, `<input type="date" id="bda-filter-${id}">`);
        // English names: the server compares them as they are.
        const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
            'October', 'November', 'December'].map((month) => `<option>${month}</option>`).join('');

        const kpi = (id, label, sub, section) => `
            <button type="button" class="bdu-panel bdu-kpi" data-section="${section}"
                style="--tone:${this.section_color(section, 'var(--cc-brand)')}">
                <div class="bdu-kpi-label">${label}</div>
                <div class="bdu-kpi-value" id="stat-${id}">0</div>
                <div class="bdu-kpi-sub">${sub}</div>
            </button>`;
        const stat = (id, label) => `
            <div class="bdu-stat"><div class="bdu-kpi-label">${label}</div><div class="bdu-kpi-value" id="stat-${id}">0</div></div>`;

        const icon = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg>';
        const box = (key, body, cls) => `
            <div class="bdu-panel bda-box ${cls || ''}" data-box="${key}">
                <div class="bdu-panel-head">
                    <span class="bdu-panel-title">${this._sections[key].title}</span>
                    <button type="button" class="bdu-icon-btn bda-box-download" title="Download image" aria-label="Download ${this._sections[key].title} as image">${icon}</button>
                    <div class="bdu-switch">
                        <button type="button" class="bda-box-graph active">Chart</button>
                        <button type="button" class="bda-box-table">Table</button>
                    </div>
                </div>
                ${body}
                <div class="bda-view bda-box-table-view" id="bda-table-${key}" style="display:none;"></div>
            </div>`;
        const list = (key) => box(key, `<div class="bda-view bda-box-graph-view" id="bda-list-${key}"></div>`);
        const canvas = (key, cls) => box(key, `<div class="bda-view bda-canvas bda-box-graph-view" id="${key}-chart-container"></div>`, cls);

        $(this.page.main).empty().append(`
            <div class="bdu bda-wrapper">
                <div class="bdu-head">
                    <h1>Business Development &amp; Registration Executive Dashboard</h1>
                    <button type="button" class="bdu-btn" id="bda-open-list">Manual records</button>
                    <button type="button" class="bdu-btn" id="bda-refresh">Refresh</button>
                </div>
                <div class="bdu-body">
                    <div class="bdu-panel bdu-filters" id="bda-filters">
                        <div class="bdu-filter-row">
                            <div class="bdu-fields">
                                ${select('year', 'Year')}
                                ${select('month', 'Month', months)}
                                ${select('company', 'Company')}
                                ${select('client', 'Client')}
                                ${select('section', 'Section')}
                                ${select('owner', 'Owner')}
                            </div>
                            <div class="bdu-filter-actions">
                                <button type="button" class="bdu-btn bdu-more-btn" aria-expanded="false">More filters <span class="bdu-more-count" style="display:none;"></span></button>
                                <button type="button" class="bdu-btn" id="bda-reset-filters">Reset</button>
                                <button type="button" class="bdu-btn is-primary" id="bda-apply-filters">Apply</button>
                            </div>
                        </div>
                        <div class="bdu-fields bdu-more">
                            ${select('source', 'Source')}
                            ${select('sector', 'Sector')}
                            ${date('from-date', 'From date')}
                            ${date('to-date', 'To date')}
                        </div>
                        <div class="bdu-tags" style="display:none;"></div>
                    </div>

                    <div class="bdu-message" id="bda-message" style="display:none;"></div>

                    <div class="bdu-kpis bda-kpis">
                        ${kpi('total', 'Total achievements', 'All sections', '')}
                        ${kpi('registrations', 'Registrations', 'Completed / Qualified', 'Registration')}
                        ${kpi('qualifications', 'Prequalifications', 'Completed / Qualified', 'Prequalification')}
                        ${kpi('pq-projects', 'PQ Projects', 'Completed / Qualified', 'PQ Project')}
                        ${kpi('rfq-invitations', 'RFQ Invitations', 'Completed / Qualified', 'RFQ Invitation')}
                    </div>

                    <div class="bdu-panel bdu-strip bda-names">
                        ${stat('companies', 'Companies supported')}
                        ${stat('clients', 'Clients covered')}
                        ${stat('vendor-nos', 'Vendor numbers')}
                        ${stat('top-company', 'Top company')}
                        ${stat('top-client', 'Top client')}
                        ${stat('peak-month', 'Best month')}
                    </div>

                    <div class="bdu-charts">
                        ${canvas('trend', 'is-wide')}
                        ${box('sections', '<div class="bda-view bda-mix bda-box-graph-view" id="bda-mix"></div>')}
                        ${canvas('quarter')}
                        ${list('companies')}
                        ${list('clients')}
                        ${list('owners')}
                        ${list('sectors')}
                    </div>

                    <div class="bdu-panel" id="bda-records">
                        <div class="bdu-tabbar">
                            <span class="bdu-panel-title">Achievement records</span>
                            <div class="bdu-tools">
                                <span id="bda-records-count"></span>
                                <button type="button" class="bdu-btn is-small" id="bda-records-download">Download Excel</button>
                                <button type="button" class="bdu-btn is-small" id="bda-prev-btn">Prev</button>
                                <span id="bda-page-info">Page 1/1</span>
                                <button type="button" class="bdu-btn is-small" id="bda-next-btn">Next</button>
                            </div>
                        </div>
                        <div class="bdu-table-wrap" id="bda-records-table"></div>
                    </div>
                </div>
            </div>
        `);
        crm_customization.add_theme_toggle($(this.page.main).find('.bdu-head'));

        $('#bda-apply-filters, #bda-refresh').on('click', () => this.load_dashboard_data());
        $('#bda-reset-filters').on('click', () => this.filter_bar.reset());
        $('#bda-open-list').on('click', () => frappe.set_route('List', 'BD Achievements'));
        $('#bda-records-download').on('click', () => this.download_records_preview());
        $('#bda-prev-btn').on('click', () => this.load_achievements_page(this._ach_page - 1));
        $('#bda-next-btn').on('click', () => this.load_achievements_page(this._ach_page + 1));
        $(this.page.main).on('click', '[data-section]', (e) => {
            $('#bda-filter-section').val($(e.currentTarget).data('section'));
            this.load_dashboard_data();
        });
    }

    /** The stage colors of the BD Control Center. */
    section_color(section, other) {
        const names = {
            'Registration': '--stage-registration',
            'Prequalification': '--stage-pq',
            'PQ Project': '--stage-pq-project',
            'RFQ Invitation': '--stage-rfq',
        };
        return names[section] ? `var(${names[section]})` : other;
    }

    /** The same color as a plain value, because a canvas cannot read a CSS variable. */
    section_hex(section) {
        const name = this.section_color(section, 'var(--cc-muted)').slice(4, -1);
        return crm_customization.bdu_color(name);
    }

    get_filters() {
        var f = {};
        var map = {
            year: 'bda-filter-year',
            month: 'bda-filter-month',
            company: 'bda-filter-company',
            client: 'bda-filter-client',
            section: 'bda-filter-section',
            owner: 'bda-filter-owner',
            source: 'bda-filter-source',
            sector: 'bda-filter-sector',
            from_date: 'bda-filter-from-date',
            to_date: 'bda-filter-to-date'
        };
        Object.entries(map).forEach(([key, id]) => {
            var el = document.getElementById(id);
            if (el && el.value) f[key] = el.value;
        });
        return f;
    }

    load_filter_options() {
        frappe.call({
            method: 'crm_customization.crm_customization.page.bd_achievements.bd_achievements.get_filter_options',
            callback: (r) => {
                if (r.message) {
                    this.populate_select('bda-filter-year', r.message.year || []);
                    this.populate_select('bda-filter-company', r.message.company || []);
                    this.populate_select('bda-filter-client', r.message.client || []);
                    this.populate_select('bda-filter-sector', r.message.sector || []);
                    this.populate_select('bda-filter-section', r.message.sections || []);
                    this.populate_select('bda-filter-owner', r.message.owner || []);
                    this.populate_select('bda-filter-source', r.message.source || []);
                }
            }
        });
    }

    populate_select(id, options) {
        var el = document.getElementById(id);
        if (!el) return;
        var current = el.value;
        el.innerHTML = '<option value="">All</option>';
        options.forEach(opt => {
            var o = document.createElement('option');
            // An option is a text, or a value with its own label.
            o.value = opt.value || opt; o.textContent = opt.label || opt;
            el.appendChild(o);
        });
        if (current) el.value = current;
    }

    load_dashboard_data() {
        // Only the answer to the last request counts, when someone clicks fast.
        const request = this._request = (this._request || 0) + 1;
        const $body = $(this.page.main).find('.bdu-body').addClass('bda-loading');
        this.filter_bar && this.filter_bar.show_state();
        frappe.call({
            method: 'crm_customization.crm_customization.page.bd_achievements.bd_achievements.get_dashboard_data',
            args: { filters: this.get_filters() },
            callback: (r) => {
                if (request === this._request && r.message) this.render_dashboard(r.message);
            },
            always: () => {
                if (request === this._request) $body.removeClass('bda-loading');
            }
        });
    }

    render_dashboard(data) {
        this.set_text('stat-total', data.total_achievements || 0);
        this.set_text('stat-companies', data.companies_supported || 0);
        this.set_text('stat-clients', data.clients_covered || 0);
        this.set_text('stat-top-client', (data.top_client && data.top_client.name) || 'N/A');
        this.set_text('stat-registrations', data.registrations || 0);
        this.set_text('stat-qualifications', data.qualifications || 0);
        this.set_text('stat-pq-projects', data.pq_projects || 0);
        this.set_text('stat-rfq-invitations', data.rfq_invitations || 0);
        this.set_text('bda-message', data.message || '');
        document.getElementById('bda-message').style.display = data.message ? '' : 'none';
        this.set_text('stat-top-company', (data.top_company && data.top_company.name) || 'N/A');
        this.set_text('stat-vendor-nos', data.vendor_nos || 0);
        this.set_text('stat-peak-month', data.peak_month || 'N/A');

        const section = $('#bda-filter-section').val();
        $(this.page.main).find('[data-section]').each((_, el) => {
            $(el).toggleClass('is-selected', !!section && el.dataset.section === section);
        });

        this._sectionData = {
            trend: data.monthly_trend || [],
            sections: data.sections_breakdown || [],
            companies: data.company_breakdown || [],
            clients: data.client_breakdown || [],
            owners: data.owner_breakdown || [],
            sectors: data.sector_breakdown || [],
            quarter: data.quarter_view || []
        };
        Object.keys(this._sections).forEach((k) => {
            var wrap = document.getElementById('bda-table-' + k);
            if (wrap) wrap.dataset.built = '';
            var tableBtn = document.querySelector(`[data-box="${k}"] .bda-box-table`);
            if (tableBtn && tableBtn.classList.contains('active')) {
                this.build_section_table(k);
            }
        });
        this.render_charts();

        // The server sends one page at a time. Prev/Next ask it for the next page.
        this._all_achievements = data.achievements || [];
        this._ach_total = data.achievements_total || 0;
        this._ach_page = 1;
        this._ach_page_size = data.achievements_page_size || 20;
        this.render_recent_achievements();
    }

    set_text(id, value) {
        var el = document.getElementById(id);
        if (el) {
            el.textContent = value;
            // Long names are cut in the strip.
            el.title = value;
        }
    }

    render_charts() {
        const data = this._sectionData;
        if (!data.trend) return;
        this.render_bar_chart('trend', data.trend);
        this.render_bar_chart('quarter', data.quarter);
        this.render_mix(data.sections);
        ['companies', 'clients', 'owners', 'sectors'].forEach((key) => this.render_list(key));
    }

    /** An empty chart area, or null after it has shown why there is nothing to draw. */
    new_canvas(key, $host, has_data) {
        if (this.charts[key]) this.charts[key].destroy();
        this.charts[key] = null;
        if (!has_data) {
            $host.html('<div class="bdu-empty">No achievements for these filters.</div>');
            return null;
        }
        return $('<canvas></canvas>').appendTo($host.empty())[0];
    }

    render_bar_chart(key, data) {
        const canvas = this.new_canvas(key, $(`#${key}-chart-container`), data.some((d) => d.count));
        if (!canvas || !window.Chart) return;
        const color = crm_customization.bdu_color;
        const ticks = { color: color('--cc-muted'), font: { size: 11 } };
        const ink = color('--cc-ink');
        const show_values = {
            id: 'values',
            afterDatasetsDraw: (chart) => {
                const ctx = chart.ctx;
                ctx.save();
                ctx.font = '700 11px Inter, "Segoe UI", sans-serif';
                ctx.fillStyle = ink;
                ctx.textAlign = 'center';
                chart.getDatasetMeta(0).data.forEach((bar, i) => {
                    if (data[i].count) ctx.fillText(data[i].count, bar.x, bar.y - 6);
                });
                ctx.restore();
            }
        };
        this.charts[key] = new Chart(canvas, {
            type: 'bar',
            plugins: [show_values],
            data: {
                labels: data.map(this._sections[key].label),
                datasets: [{ data: data.map((d) => d.count), backgroundColor: color('--cc-brand'), borderRadius: 4, maxBarThickness: 44 }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                layout: { padding: { top: 18 } },
                plugins: { legend: { display: false } },
                scales: {
                    x: { grid: { display: false }, border: { color: color('--cc-line-strong') }, ticks },
                    y: { beginAtZero: true, grid: { color: color('--cc-line') }, border: { display: false }, ticks: { ...ticks, precision: 0, maxTicksLimit: 6 } }
                }
            }
        });
    }

    render_mix(data) {
        const $host = $('#bda-mix');
        const canvas = this.new_canvas('mix', $host, data.length);
        if (!canvas) return;
        const total = data.reduce((sum, d) => sum + d.count, 0);
        $host.html(`
            <div class="bda-donut"><div class="bda-donut-center"><b>${total}</b>total</div></div>
            <div class="bda-mix-legend">${data.map((d) => `
                <div><i style="background:${this.section_color(d.sections, 'var(--cc-muted)')}"></i><span>${this.esc(d.sections)}</span><b>${d.count}</b></div>`).join('')}
            </div>`);
        $host.find('.bda-donut').prepend(canvas);
        if (!window.Chart) return;
        this.charts.mix = new Chart(canvas, {
            type: 'doughnut',
            data: {
                labels: data.map((d) => d.sections),
                datasets: [{
                    data: data.map((d) => d.count),
                    backgroundColor: data.map((d) => this.section_hex(d.sections)),
                    borderColor: crm_customization.bdu_color('--cc-surface'),
                    borderWidth: 2
                }]
            },
            options: { responsive: true, maintainAspectRatio: false, cutout: '70%', plugins: { legend: { display: false } } }
        });
    }

    render_list(key) {
        const cfg = this._sections[key];
        const data = this._sectionData[key].slice(0, cfg.limit || undefined);
        const max = Math.max(...data.map((d) => d.count), 1);
        const empty = {
            owners: 'No owner. Manual records have none.',
            sectors: 'No sector. Only manual records have one.',
        }[key] || 'No achievements for these filters.';
        $(`#bda-list-${key}`).html(data.length ? `<div class="bdu-bars">${data.map((d) => `
            <div class="bdu-bar">
                <span class="bdu-bar-name" title="${this.esc(cfg.label(d))}">${this.esc(cfg.label(d))}</span>
                <span class="bdu-bar-track"><span style="width:${(d.count / max) * 100}%; background:var(--cc-brand)"></span></span>
                <span class="bdu-bar-value">${d.count}</span>
            </div>`).join('')}</div>` : `<div class="bdu-empty">${empty}</div>`);
    }

    load_achievements_page(page) {
        var pages = Math.max(1, Math.ceil((this._ach_total || 0) / this._ach_page_size));
        if (page < 1 || page > pages) return;
        var request = this._ach_request = (this._ach_request || 0) + 1;
        frappe.call({
            method: 'crm_customization.crm_customization.page.bd_achievements.bd_achievements.get_achievements_page',
            args: { filters: this.get_filters(), page: page },
            callback: (r) => {
                if (request !== this._ach_request) return;
                this._all_achievements = r.message || [];
                this._ach_page = page;
                this.render_recent_achievements();
            }
        });
    }

    render_recent_achievements() {
        const rows = this._all_achievements || [];
        const pages = Math.max(1, Math.ceil((this._ach_total || 0) / this._ach_page_size));
        this.set_text('bda-page-info', `Page ${this._ach_page}/${pages}`);
        this.set_text('bda-records-count', `${this._ach_total} records`);
        $('#bda-prev-btn').prop('disabled', this._ach_page <= 1);
        $('#bda-next-btn').prop('disabled', this._ach_page >= pages);

        const head = ['Date', 'Section', 'Achievement', 'Company', 'Client', 'Owner', 'Source', 'Vendor no.', 'Sector'];
        $('#bda-records-table').html(rows.length ? `
            <table class="bdu-table">
                <thead><tr>${head.map((label) => `<th>${label}</th>`).join('')}</tr></thead>
                <tbody>${rows.map((row) => this.record_html(row)).join('')}</tbody>
            </table>` : '<div class="bdu-empty">No achievements for these filters.</div>');
    }

    record_html(row) {
        const text = (value) => (value ? this.esc(value) : '<span class="bdu-none">-</span>');
        const is_task = row.source === 'Task';
        const link = `/app/${is_task ? 'task' : 'bd-achievements'}/${encodeURIComponent(row.name)}`;
        const section = row.sections
            ? `<span class="bdu-pill"><span style="color:${this.section_color(row.sections, 'inherit')}">&#9679;</span> ${this.esc(row.sections)}</span>`
            : text('');
        return `<tr>
            <td>${row.date ? this.esc(frappe.datetime.str_to_user(row.date)) : text('')}</td>
            <td>${section}</td>
            <td class="is-wrap"><a href="${link}">${this.esc(row.achievement || row.name)}</a></td>
            <td>${text(row.company)}</td>
            <td>${text(row.client)}</td>
            <td>${text(row.owner_name)}</td>
            <td>${is_task ? this.esc(row.name) : 'Manual'}</td>
            <td>${text(row.vendor_no)}</td>
            <td>${text(row.sector)}</td>
        </tr>`;
    }

    setup_box_controls() {
        document.querySelectorAll('.bda-box').forEach((box) => {
            box.querySelector('.bda-box-graph').addEventListener('click', () => this.toggle_section_view(box.dataset.box, 'graph'));
            box.querySelector('.bda-box-table').addEventListener('click', () => this.toggle_section_view(box.dataset.box, 'table'));
            box.querySelector('.bda-box-download').addEventListener('click', () => this.download_section_view(box.dataset.box));
        });
    }

    toggle_section_view(key, view) {
        var box = document.querySelector(`[data-box="${key}"]`);
        if (!box) return;
        var graphBtn = box.querySelector('.bda-box-graph');
        var tableBtn = box.querySelector('.bda-box-table');
        var graphView = box.querySelector('.bda-box-graph-view');
        var tableView = box.querySelector('.bda-box-table-view');
        if (!graphView || !tableView) return;
        var isTable = view === 'table';
        graphBtn.classList.toggle('active', !isTable);
        tableBtn.classList.toggle('active', isTable);
        graphView.style.display = isTable ? 'none' : '';
        tableView.style.display = isTable ? '' : 'none';
        if (isTable && !tableView.dataset.built) {
            this.build_section_table(key);
        }
    }

    build_section_table(key) {
        var cfg = this._sections[key];
        var data = (this._sectionData[key] || []).slice(0, cfg.limit || undefined);
        var wrap = document.getElementById('bda-table-' + key);
        if (!wrap) return;
        wrap.dataset.built = '1';
        if (!data.length) {
            wrap.innerHTML = '<div class="bdu-empty">No achievements for these filters.</div>';
            return;
        }
        var head = '<tr>' + cfg.headers.map((h) => '<th>' + this.esc(h) + '</th>').join('') + '</tr>';
        var body = data.map((d, i) =>
            '<tr>' + cfg.row(d, i).map((c) => '<td>' + this.esc(c) + '</td>').join('') + '</tr>'
        ).join('');
        wrap.innerHTML = '<div class="bdu-table-wrap"><table class="bdu-table"><thead>'
            + head + '</thead><tbody>' + body + '</tbody></table></div>';
    }

    download_section_view(key) {
        var cfg = this._sections[key];
        var data = (this._sectionData[key] || []).slice(0, cfg.limit || undefined);
        if (!data.length) {
            frappe.msgprint({ title: __('Info'), message: __('No data available to download.'), indicator: 'blue' });
            return;
        }
        var box = document.querySelector(`[data-box="${key}"]`);
        var isTable = box && box.querySelector('.bda-box-table').classList.contains('active');
        var filename = cfg.title.replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '_');
        var canvas = null;

        if (isTable) {
            canvas = this.draw_table_to_canvas(cfg.title, cfg.headers, data.map(cfg.row));
            if (!canvas) {
                frappe.msgprint({ title: __('Info'), message: __('Could not generate the image.'), indicator: 'red' });
                return;
            }
            this.download_canvas(canvas, filename);
        } else {
            // All graph views (including trend/quarter) are rendered offscreen
            // so the download is always full-size, crisp, and independent of
            // the current scroll position or container clipping.
            this.render_offscreen_graph(key, (canvas) => {
                if (!canvas) {
                    frappe.msgprint({ title: __('Info'), message: __('Could not generate the image.'), indicator: 'red' });
                    return;
                }
                this.download_canvas(canvas, filename);
            });
        }
    }

    download_records_preview() {
        if (!this._ach_total) {
            frappe.msgprint({ title: __('Info'), message: __('No records available to export.'), indicator: 'blue' });
            return;
        }
        frappe.call({
            method: 'crm_customization.crm_customization.page.bd_achievements.bd_achievements.export_records',
            args: { filters: this.get_filters() },
            callback: (r) => {
                if (!r.message || !r.message.content) {
                    frappe.msgprint({ title: __('Info'), message: __('No records available to export.'), indicator: 'blue' });
                    return;
                }
                var a = document.createElement('a');
                a.href = 'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,'
                    + r.message.content;
                a.download = r.message.filename || 'BD Achievement Records.xlsx';
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
            },
            error: () => {
                frappe.msgprint({ title: __('Error'), message: __('Failed to export records.'), indicator: 'red' });
            }
        });
    }

    render_offscreen_graph(key, callback) {
        if (!window.Chart) { callback(null); return; }
        var cfg = this._sections[key];
        var data = (this._sectionData[key] || []).slice(0, cfg.limit || undefined);
        if (!data.length) { callback(null); return; }

        // Render into a fixed-size offscreen container so Chart.js can
        // properly lay out the chart without depending on the live DOM.
        var isVerticalBar = (key === 'trend' || key === 'quarter');
        var width, height;
        if (key === 'sections') {
            width = 560; height = 320;
        } else if (isVerticalBar) {
            width = 700; height = 340;
        } else {
            width = 620; height = Math.max(260, data.length * 44 + 80);
        }

        var wrapper = document.createElement('div');
        wrapper.style.cssText = `position:fixed;left:-9999px;top:0;width:${width}px;height:${height}px;z-index:-1;overflow:hidden;`;
        var canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        wrapper.appendChild(canvas);
        document.body.appendChild(wrapper);

        var finish = (chart) => {
            // rAF ensures the canvas has been painted before we capture it
            requestAnimationFrame(() => {
                callback(chart.canvas);
                setTimeout(() => {
                    chart.destroy();
                    if (wrapper.parentNode) wrapper.parentNode.removeChild(wrapper);
                }, 500);
            });
        };

        if (key === 'sections') {
            var colors = data.map((d) => this.section_hex(d.sections));
            var totalCount = data.reduce((s, d) => s + (d.count || 0), 0);

            // Plugin: draw the count on each slice + total in the donut centre
            var donutNumbersPlugin = {
                id: 'donutNumbers',
                afterDatasetsDraw(ch) {
                    var meta = ch.getDatasetMeta(0);
                    var c2 = ch.ctx;
                    c2.save();
                    c2.textAlign = 'center';
                    c2.textBaseline = 'middle';

                    // Count on each slice (skip very thin slices to avoid clutter)
                    c2.font = 'bold 13px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
                    c2.fillStyle = '#ffffff';
                    meta.data.forEach((arc, i) => {
                        var val = ch.data.datasets[0].data[i];
                        if (!val || (val / totalCount) < 0.04) return;
                        var p = arc.getCenterPoint();
                        c2.fillText(val, p.x, p.y);
                    });

                    // Total in the centre
                    var area = ch.chartArea;
                    var cx = (area.left + area.right) / 2;
                    var cy = (area.top + area.bottom) / 2;
                    c2.fillStyle = '#1a202c';
                    c2.font = 'bold 26px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
                    c2.fillText(totalCount, cx, cy - 8);
                    c2.fillStyle = '#8a94a6';
                    c2.font = '500 12px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
                    c2.fillText('Total', cx, cy + 14);
                    c2.restore();
                }
            };

            var chart = new Chart(canvas, {
                type: 'doughnut',
                plugins: [bda_chart_bg_plugin, donutNumbersPlugin],
                data: {
                    labels: data.map(cfg.label),
                    datasets: [{
                        data: data.map((d) => d.count),
                        backgroundColor: colors.slice(0, data.length),
                        borderWidth: 2,
                        borderColor: '#fff'
                    }]
                },
                options: {
                    responsive: false,
                    maintainAspectRatio: false,
                    animation: false,
                    cutout: '60%',
                    layout: { padding: 10 },
                    plugins: {
                        legend: {
                            display: true,
                            position: 'right',
                            labels: {
                                boxWidth: 14,
                                padding: 12,
                                font: { size: 12 },
                                // Legend text now includes count and percentage
                                generateLabels: (ch) => {
                                    var ds = ch.data.datasets[0];
                                    return ch.data.labels.map((label, i) => {
                                        var val = ds.data[i];
                                        var pct = totalCount ? Math.round(val / totalCount * 100) : 0;
                                        return {
                                            text: `${label}: ${val} (${pct}%)`,
                                            fillStyle: ds.backgroundColor[i],
                                            strokeStyle: '#ffffff',
                                            lineWidth: 1,
                                            hidden: false,
                                            index: i
                                        };
                                    });
                                }
                            }
                        },
                        tooltip: { enabled: false }
                    }
                }
            });
            finish(chart);
            return;
        }

        if (isVerticalBar) {
            var ctx = canvas.getContext('2d');
            var grad = ctx.createLinearGradient(0, 0, 0, height * 0.75);
            grad.addColorStop(0, '#1d4ed8');
            grad.addColorStop(1, '#1d4ed8');

            var maxVal = Math.max(...data.map(d => d.count), 1);

            // Plugin: draw count value above each bar
            var offscreenCountPlugin = {
                id: 'offscreenCountLabels',
                afterDatasetsDraw(ch) {
                    var meta = ch.getDatasetMeta(1);
                    if (!meta || !meta.data) return;
                    var c2 = ch.ctx;
                    c2.save();
                    c2.font = 'bold 12px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
                    c2.fillStyle = '#1a202c';
                    c2.textAlign = 'center';
                    meta.data.forEach((bar, i) => {
                        var val = ch.data.datasets[1].data[i];
                        c2.fillText(val, bar.x, bar.y - 6);
                    });
                    c2.restore();
                }
            };

            var barChart = new Chart(canvas, {
                type: 'bar',
                plugins: [bda_chart_bg_plugin, offscreenCountPlugin],
                data: {
                    labels: data.map(cfg.label),
                    datasets: [
                        {
                            label: 'bg',
                            data: data.map(() => maxVal),
                            backgroundColor: '#f0f2f5',
                            borderRadius: 8,
                            borderSkipped: false,
                            barPercentage: 0.55,
                            categoryPercentage: 0.75,
                            order: 2
                        },
                        {
                            label: 'Achievements',
                            data: data.map(d => d.count),
                            backgroundColor: grad,
                            borderRadius: 8,
                            borderSkipped: false,
                            barPercentage: 0.55,
                            categoryPercentage: 0.75,
                            order: 1
                        }
                    ]
                },
                options: {
                    responsive: false,
                    maintainAspectRatio: false,
                    grouped: false,
                    layout: { padding: { top: 24, bottom: 10, left: 10, right: 10 } },
                    animation: false,
                    plugins: {
                        legend: { display: false },
                        tooltip: { enabled: false }
                    },
                    scales: {
                        x: {
                            grid: { display: false },
                            border: { display: false },
                            ticks: { color: '#6b7280', font: { size: 11 }, padding: 4 }
                        },
                        y: {
                            display: false,
                            beginAtZero: true,
                            max: maxVal * 1.2
                        }
                    }
                }
            });
            finish(barChart);
            return;
        }

        var barColors = '#1d4ed8';

        var horizChart = new Chart(canvas, {
            type: 'bar',
            plugins: [bda_chart_bg_plugin],
            data: {
                labels: data.map(cfg.label),
                datasets: [{ data: data.map((d) => d.count), backgroundColor: barColors, borderRadius: 4, barThickness: 20 }]
            },
            options: {
                indexAxis: 'y',
                responsive: false,
                maintainAspectRatio: false,
                animation: false,
                plugins: { legend: { display: false }, tooltip: { enabled: false } },
                scales: {
                    x: {
                        beginAtZero: true,
                        grid: { color: '#eef0f4' },
                        border: { display: false },
                        ticks: { precision: 0 }
                    },
                    y: {
                        grid: { display: false },
                        border: { display: false },
                        ticks: { font: { size: 11 } }
                    }
                }
            }
        });
        finish(horizChart);
    }

    draw_table_to_canvas(title, headers, rows, rowHeight) {
        var font = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
        var headerFont = 'bold 13px ' + font;
        var bodyFont = '12px ' + font;
        var titleFont = 'bold 15px ' + font;
        var cellPad = 10;
        var measureCtx = document.createElement('canvas').getContext('2d');
        var measure = (txt, f) => { measureCtx.font = f; return measureCtx.measureText(txt === null || txt === undefined ? '' : String(txt)).width; };

        var colW = headers.map((h) => measure(h, headerFont) + cellPad * 2);
        rows.forEach((r) => r.forEach((c, i) => {
            var w = measure(c, bodyFont) + cellPad * 2;
            if (w > colW[i]) colW[i] = w;
        }));
        colW = colW.map((w) => Math.max(w, 70));

        var tableW = colW.reduce((a, b) => a + b, 0);
        var titleH = 42;
        var headerH = 32;
        var rowH = rowHeight || 27;
        var pad = 12;

        var canvas = document.createElement('canvas');
        canvas.width = tableW + pad * 2;
        canvas.height = titleH + headerH + rows.length * rowH + pad * 2;

        var ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        ctx.textBaseline = 'middle';
        ctx.font = titleFont;
        ctx.fillStyle = '#1f2937';
        ctx.fillText(title, pad, pad + titleH / 2);

        var y0 = pad + titleH;
        var x;
        var y;

        ctx.fillStyle = '#1d4ed8';
        ctx.fillRect(pad, y0, tableW, headerH);
        ctx.fillStyle = '#ffffff';
        ctx.font = headerFont;
        x = pad;
        headers.forEach((h, i) => {
            ctx.fillText(String(h), x + cellPad, y0 + headerH / 2);
            x += colW[i];
        });

        ctx.font = bodyFont;
        y = y0 + headerH;
        rows.forEach((r, ri) => {
            ctx.fillStyle = ri % 2 ? '#f8f9fb' : '#ffffff';
            ctx.fillRect(pad, y, tableW, rowH);
            ctx.fillStyle = '#374151';
            x = pad;
            r.forEach((c, ci) => {
                ctx.fillText(c === null || c === undefined ? '' : String(c), x + cellPad, y + rowH / 2);
                x += colW[ci];
            });
            ctx.strokeStyle = '#eef0f4';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(pad, y + rowH);
            ctx.lineTo(pad + tableW, y + rowH);
            ctx.stroke();
            y += rowH;
        });

        ctx.strokeStyle = '#dde1e7';
        ctx.strokeRect(pad, y0, tableW, headerH + rows.length * rowH);
        return canvas;
    }

    download_canvas(canvas, filename) {
        var save = function(url) {
            var a = document.createElement('a');
            a.href = url;
            a.download = filename + '.png';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
        };
        if (canvas.toBlob) {
            canvas.toBlob((blob) => {
                if (blob) {
                    var url = URL.createObjectURL(blob);
                    save(url);
                    setTimeout(() => URL.revokeObjectURL(url), 3000);
                } else {
                    save(canvas.toDataURL('image/png'));
                }
            }, 'image/png');
        } else {
            save(canvas.toDataURL('image/png'));
        }
    }

    esc(s) {
        return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => (
            { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
        ));
    }
};
