export const CONFIRMATION_INVOICE_SETTING = 'booking_confirmation_invoice_mode'

export type ConfirmationInvoiceMode = 'review' | 'automatic'

export function confirmationInvoiceMode(value: unknown): ConfirmationInvoiceMode {
  return value === 'automatic' ? 'automatic' : 'review'
}

export function isDirectHire(booking: {
  service_type: string | null
  vendor_id: string | null
  is_enquiry: number | boolean
}): boolean {
  return !booking.vendor_id && !booking.is_enquiry && (booking.service_type === 'vehicle' || booking.service_type === null)
}

export function isInvoiceEmail(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 254 && /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(value)
}
