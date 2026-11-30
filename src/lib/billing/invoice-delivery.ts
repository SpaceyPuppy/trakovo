import { execute, newId, query, withTransaction } from '@/lib/db'
import { MicrosoftMailRejection, sendMicrosoftInvoice } from '@/lib/email'
import { getMicrosoftAccessToken } from '@/lib/microsoft-token'
import { BillingError } from './errors'
import { getInvoiceEmailPreview, getInvoicePdf } from './invoice-documents'
import { isInvoiceEmail } from './confirmation-invoice-settings'
import { issueConfirmationDraft, lockConfirmationInvoiceForSend } from './ledger'

export interface InvoiceDelivery {
  id: string
  recipient: string
  actor: string
  status: 'sending' | 'accepted' | 'failed' | 'unknown'
  detail: string | null
  created_at: string
}

const attemptColumns = `id, recipient, actor,
  CASE WHEN status = 'sending' AND created_at < DATE_SUB(NOW(3), INTERVAL 2 MINUTE)
    THEN 'unknown' ELSE status END AS status, detail,
  DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%s') AS created_at`

export function listInvoiceDeliveries(invoiceId: string): Promise<InvoiceDelivery[]> {
  return query<InvoiceDelivery>(
    `SELECT ${attemptColumns} FROM InvoiceDelivery WHERE invoice_id = ? ORDER BY InvoiceDelivery.created_at DESC, id DESC LIMIT 30`, [invoiceId]
  )
}

function readDeliveryMessage(body: Record<string, unknown>) {
  const { recipient, subject, message, last_attempt_id: lastAttemptId, acknowledge_previous: acknowledge } = body
  if (!isInvoiceEmail(recipient)) {
    throw new BillingError('Enter a valid recipient email address', 400)
  }
  if (typeof subject !== 'string' || !subject.trim() || subject.length > 512 || /[\r\n]/.test(subject)) {
    throw new BillingError('Enter a subject of up to 512 characters', 400)
  }
  if (typeof message !== 'string' || !message.trim() || message.length > 20_000 || !(lastAttemptId === null || typeof lastAttemptId === 'string')) {
    throw new BillingError('Review the invoice email and try again', 400)
  }
  return { recipient, subject, message, lastAttemptId, acknowledge }
}

export async function deliverInvoice(invoiceId: string, actor: string, body: Record<string, unknown>, mode: 'issued' | 'review' | 'automatic' = 'issued'): Promise<void> {
  let delivery = mode === 'automatic' ? null : readDeliveryMessage(body)
  const token = await getMicrosoftAccessToken()
  if (!token) throw new BillingError('Connect Microsoft 365 in Settings before sending invoices', 409)
  if (mode !== 'issued') await issueConfirmationDraft(invoiceId, actor, mode === 'automatic')
  delivery ??= readDeliveryMessage({ ...await getInvoiceEmailPreview(invoiceId), last_attempt_id: null })
  const { recipient, subject, message, lastAttemptId, acknowledge } = delivery
  const attachment = await getInvoicePdf(invoiceId)
  if (attachment.pdf.length > 3_000_000) throw new BillingError('This invoice is too large to attach. Download the PDF to send it separately.', 413)

  const id = newId()
  await withTransaction(async transaction => {
    const invoice = mode === 'issued'
      ? await transaction.queryOne<{ status: string }>('SELECT status FROM Invoice WHERE id = ? FOR UPDATE', [invoiceId])
      : await lockConfirmationInvoiceForSend(transaction, invoiceId, mode === 'automatic')
    if (!invoice) throw new BillingError('Invoice not found', 404)
    if (!['issued', 'part_paid', 'paid'].includes(invoice.status)) throw new BillingError('Only issued invoices can be emailed', 409)
    if (mode === 'automatic' && invoice.status !== 'issued') {
      throw new BillingError('Review the current payment and sending status before emailing this invoice.', 409, 'confirmation_invoice_review')
    }
    const latest = await transaction.queryOne<InvoiceDelivery>(
      `SELECT ${attemptColumns} FROM InvoiceDelivery WHERE invoice_id = ? ORDER BY InvoiceDelivery.created_at DESC, id DESC LIMIT 1`, [invoiceId]
    )
    if ((latest?.id ?? null) !== lastAttemptId || latest?.status === 'sending') {
      throw new BillingError('A send attempt has changed. Open the email again to review its current status.', 409, 'invoice_delivery_changed')
    }
    if ((latest?.status === 'accepted' || latest?.status === 'unknown') && acknowledge !== true) {
      throw new BillingError('Confirm that you intend to send another copy', 409)
    }
    await transaction.execute(
      `INSERT INTO InvoiceDelivery (id, invoice_id, recipient, actor, status, created_at) VALUES (?, ?, ?, ?, 'sending', NOW(3))`,
      [id, invoiceId, recipient, actor]
    )
  })

  let status: InvoiceDelivery['status'] = 'accepted'
  let detail: string | null = null
  try {
    await sendMicrosoftInvoice(token, recipient, subject.trim(), message, { name: `${attachment.number}.pdf`, pdf: attachment.pdf })
  } catch (error) {
    const rejected = error instanceof MicrosoftMailRejection && error.status >= 400 && error.status < 500 && error.status !== 408
    status = rejected ? 'failed' : 'unknown'
    detail = rejected ? `Microsoft rejected the message (HTTP ${error.status}).` : 'Microsoft did not confirm whether it accepted this email. Check Sent Items before sending another copy.'
  }
  try {
    await execute('UPDATE InvoiceDelivery SET status = ?, detail = ? WHERE id = ?', [status, detail, id])
  } catch (error) {
    console.error('[invoice-delivery] Could not save send result', error)
    throw new BillingError('Delivery status could not be saved. Check Microsoft Sent Items before sending another copy.', 503)
  }
  if (detail) throw new BillingError(detail, 502)
  await execute(
    `UPDATE Booking b JOIN Invoice i ON i.booking_id = b.id
     SET b.confirmation_invoice_error = NULL WHERE i.id = ? AND b.confirmation_invoice_error IS NOT NULL`, [invoiceId]
  ).catch(error => console.error('[invoice-delivery] Could not clear booking invoice message', error))
}
