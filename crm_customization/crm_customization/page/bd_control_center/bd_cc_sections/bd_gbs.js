// Copyright (c) 2026, Finbyz and contributors
// For license information, please see license.txt
//
// BD GBS tab: one page per package, with its stages and follow-ups.

frappe.provide('crm_customization');

crm_customization.BDCCGBS = class extends crm_customization.BDCCRegistration {
	list_prefix() { return 'bdg'; }
	list_title() { return __('GBS packages'); }
	list_search_hint() { return __('Search GBS, client, category...'); }
	list_doctype() { return 'BD GBS'; }
	list_fields() { return ['name', 'gbs', 'client', 'subsidiary_company', 'category']; }
	list_order_by() { return 'client asc, creation asc'; }
	list_empty_message() { return __('No GBS yet.'); }
	list_row_title(row) { return row.gbs; }
	list_row_badge(row) { return row.category; }
	list_row_status() { return ''; }
	list_row_meta(row) { return [row.client, row.subsidiary_company]; }
	list_match(row) { return [row.name, row.gbs, row.client, row.subsidiary_company, row.category].filter(Boolean).join(' '); }

	page_method() { return crm_customization.BD_TASK_API + 'get_gbs_page'; }

	actions() {
		return {
			...super.actions(),
			'link-project': () => this.when_clean(() => this.dialogs.link_project(this.data)),
			'new-project': () => this.when_clean(() => this.dialogs.new_project(this.data)),
			'unlink-project': ($el) => this.when_clean(() => this.dialogs.unlink_project(this._saved_doc, String($el.data('project')))),
		};
	}

	new_form() {
		const approved = ['reg_status', 'in', ['Completed', 'Qualified']];
		return {
			title: __('New GBS'),
			note: __('Category is filled by the first Prequalification.'),
			method: crm_customization.BD_API + 'create_package',
			fields: [
				{
					fieldname: 'registration', label: __('BD Registration'), fieldtype: 'Link', options: 'BD Registration', reqd: 1,
					get_query: () => ({ filters: [...this.context_filters(), approved] }),
					description: __('Only Completed or Qualified registrations are listed.'),
				},
				{ fieldtype: 'Column Break' },
				{ fieldname: 'gbs', label: __('GBS Name'), fieldtype: 'Data', reqd: 1 },
				{ fieldtype: 'Column Break' },
				crm_customization.bd_package_owner_field(),
			],
			values: {},
		};
	}

	save() {
		const values = this.form.get_values();
		if (!values) return;
		this.save_form(frappe.xcall(crm_customization.BD_TASK_API + 'save_gbs', {
			name: this._saved_doc,
			modified: this.data.package.modified,
			gbs: values.gbs,
			assigned_to: values.assigned_to || '',
		}));
	}

	view() { return new crm_customization.BDGBSView(this.data, this.follow_up_stage()); }

	render_page() {
		this.$body.html(this.view().html());
		const fixed = (fieldname, label, description) => ({ fieldname, label, description, fieldtype: 'Data', read_only: 1 });
		const [package_row] = this.data.packages;
		const owner = crm_customization.bd_package_owner_field(package_row.assigned_to, package_row.assigned_to_name);
		this.make_form([
			{ fieldname: 'gbs', label: __('GBS Name'), fieldtype: 'Data', reqd: 1, read_only: this.data.can_write ? 0 : 1 },
			{ ...owner, read_only: this.data.can_write ? 0 : 1 },
			{ fieldtype: 'Column Break' },
			fixed('category', __('Category'), __('Set by the first Prequalification.')),
			{ fieldtype: 'Column Break' },
			fixed('client', __('Client')),
			fixed('subsidiary_company', __('Subsidiary Company')),
		]);
	}

	saved_values() { return this.data.package; }
};

crm_customization.BDGBSView = class extends crm_customization.BDRegistrationView {
	html() {
		const { package: gbs, registration, packages } = this.data;
		return `
			<div class="sc-form-section">
				<div class="sc-form-section-header">
					<h2>${this.esc(gbs.gbs)}</h2>
					<span class="text-muted small">${this.esc(gbs.name)}</span>
					${this.record_link('bd_registration', registration.name, `${registration.client} · ${registration.name}`)}
				</div>
				<div class="bdr-form"></div>
			</div>
			<div class="sc-form-section">
				<div class="sc-form-section-header"><h2>${__('Stages')}</h2></div>
				<p class="text-muted small">${__('Each row is one Task. Click a row to open it.')}</p>
				${this.stages_table(packages)}
			</div>
			${this.projects_html()}
			${packages[0].stages.length ? this.follow_ups_html() : ''}
		`;
	}

	projects_html() {
		const { rows, block_reason, can_create } = this.data.project_links;
		const { can_write } = this.data;
		const note = block_reason || __('The ERPNext Projects this GBS became. Click a row to open it.');
		const button = (action, label) => `
			<button class="sc-add-row-btn" data-action="${action}" ${block_reason ? 'disabled' : ''}>+ ${label}</button>`;
		const heads = [__('Project'), __('Project Name'), __('Customer'), __('Status'), ''];
		return `
			<div class="sc-form-section bdr-projects">
				<div class="sc-form-section-header"><h2>${__('Linked Projects')}</h2></div>
				<p class="text-muted small">${this.esc(note)}</p>
				<div class="sc-table-wrap"><table class="sc-child-table">
					<thead><tr>${heads.map((head) => `<th>${head}</th>`).join('')}</tr></thead>
					<tbody>${rows.map((row) => this.project_row(row, can_write)).join('')
						|| `<tr class="sc-no-data-row"><td colspan="5">${__('None yet')}</td></tr>`}</tbody>
				</table></div>
				${can_write ? `<div class="bdr-add-bar">
					${can_create ? button('new-project', __('New project')) : ''}
					${button('link-project', __('Link existing'))}
				</div>` : ''}
			</div>
		`;
	}

	project_row(row, can_write) {
		const name = this.esc(row.name);
		const open = row.can_open ? `class="bdr-click" data-action="open-project" data-project="${name}"` : '';
		return `
			<tr ${open}>
				<td>${name}</td>
				<td>${row.can_open ? this.esc(row.project_name) : __('You have no access to this Project.')}</td>
				<td>${this.esc(row.customer)}</td>
				<td>${this.esc(__(row.status || ''))}</td>
				<td>${can_write ? `<button class="bdr-chip" data-action="unlink-project" data-project="${name}">${__('Remove')}</button>` : ''}</td>
			</tr>`;
	}
};
