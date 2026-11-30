import { after } from 'next/server'
import { execute } from '@/lib/db'
import { BillingError } from './errors'
import { prepareConfirmationInvoice } from './ledger'
import { deliverInvoice } from './invoice-delivery'

export async function recordConfirmationInvoiceError(bookingId: string, error: unknown): Promise<void> {
  const message = error instanceof BillingError ? error.message : 'Could not prepare or send the invoice. Review billing and try again.'
  console.error('[confirmation-invoice]', error instanceof BillingError ? error.code : error)
  await execute(
    `UPDATE Booking SET confirmation_invoice_error = ? WHERE id = ? AND status = 'confirmed' AND invoice_on_confirmation = 1`,
    [message.slice(0, 500), bookingId]
  ).catch(storageError => console.error('[confirmation-invoice] Could not save the booking message', storageError))
}

export async function stageConfirmationInvoice(bookingId: string, actor: string): Promise<void> {
  try {
    const { invoiceId, automatic } = await prepareConfirmationInvoice(bookingId, actor)
    if (!automatic) return
    after(async () => {
      try {
        await deliverInvoice(invoiceId, actor, {}, 'automatic')
      } catch (error) {
        if (error instanceof BillingError && ['confirmation_invoice_review', 'confirmation_invoice_ineligible', 'invoice_delivery_changed'].includes(error.code)) return
        await recordConfirmationInvoiceError(bookingId, error)
      }
    })
  } catch (error) {
    if (error instanceof BillingError && error.code === 'confirmation_invoice_ineligible') return
    await recordConfirmationInvoiceError(bookingId, error)
  }
}
