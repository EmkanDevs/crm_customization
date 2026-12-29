import frappe

BUSINESS_REQUEST_STATUS = {"Cancelled": "Cancel", "Completed": "Completed"}


def update_br_status(doc, method=None):
    """The linked Business Request follows the status of its Project."""
    request = doc.get("custom_business_request")
    if not request:
        return

    is_new_link = doc.has_value_changed("custom_business_request")
    if is_new_link and not doc.flags.ignore_permissions:
        # An error here also undoes the save of the Project.
        frappe.has_permission("Business Request", "read", doc=request, throw=True)
    # Other saves must not overwrite a status that was set by hand on the request.
    if is_new_link or doc.has_value_changed("status"):
        status = BUSINESS_REQUEST_STATUS.get(doc.status, "On-Going")
        frappe.db.set_value("Business Request", request, "status", status)
