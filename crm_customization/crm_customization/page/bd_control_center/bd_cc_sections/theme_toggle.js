// Copyright (c) 2026, Finbyz and contributors
// For license information, please see license.txt
//
// Day / Night button in the page header.

frappe.provide('crm_customization');

/** Uses Frappe's own theme, so the choice covers the whole Desk and is remembered per user. */
crm_customization.add_theme_toggle = function ($header) {
	const root = document.documentElement;
	const label = __('Switch between day and night mode');
	$(`<button type="button" class="bd-cc-theme-toggle" title="${label}" aria-label="${label}"></button>`)
		.appendTo($header)
		.on('click', () => {
			const theme = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
			root.setAttribute('data-theme-mode', theme); // Desk watches this and repaints
			frappe.xcall('frappe.core.doctype.user.user.switch_theme', { theme: toTitle(theme) });
		});
};
