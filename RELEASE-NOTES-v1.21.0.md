# Trakovo v1.21.0

## Direct booking invoices

Customers can request an invoice on the website or mobile booking app. Admins can set the same preference in Quick Add and Edit booking. Synced Microsoft calendar events identify opted-in bookings.

**Settings → Booking App → Direct booking invoices** controls what happens at confirmation. **Review before sending** is the default. It creates a draft, and staff can open the PDF, review the email and choose **Issue & send**. **Automatically send** creates, issues and emails an invoice through Microsoft 365 for newly confirmed, opted-in bookings. Existing review drafts stay available for staff review. An interrupted or failed send is visible in Admin, and existing invoices remain linked to the original booking.

## Booking edits and invoice templates

- Edit the vehicle, dates, contact details, trip legs and pricing on an existing Admin booking. The edit checks vehicle availability and records the changed fields in the booking history.
- Open the PDF or email it from an issued invoice in Admin. The invoice shows delivery history and asks staff to review uncertain outcomes before retrying.
- **Settings → Templates** contains the existing email and SMS templates and the new A4 invoice PDF and invoice email editors. Newly issued invoices keep their generated PDF.

## cPanel installation

**Full cPanel install required.** This release upgrades the Next.js runtime to 16.4.5 to address the November 2026 security advisories. Use the full `trakovo-v1.21.0.zip` package during a maintenance window. Back up the database and application, apply migrations `0006-invoice-documents-and-delivery.sql` and `0007-confirmation-invoice.sql`, then install the package, run **Run NPM Install** and restart Passenger. The existing Node.js requirement remains 24.22.1 or newer in the 24.x line. Follow [PENDING-DEPLOY.md](PENDING-DEPLOY.md) for rollback and live verification.
