import { queryOne, withTransaction, newId, type DbTransaction } from '@/lib/db'
import {
  addBillingEvent,
  addDaysIso,
  assertPositiveMoney,
  createInvoice,
  databaseToday,
  lineDescription,
  normaliseCurrency,
  optionalIsoDate,
  readMoney,
  type BillableBooking,
  type CreatedInvoice,
  type InvoiceStatus,
} from './core'
import { CONFIRMATION_INVOICE_SETTING, confirmationInvoiceMode, isDirectHire, isInvoiceEmail, type ConfirmationInvoiceMode } from './confirmation-invoice-settings'
import { BillingError } from './errors'
import { captureIssuedInvoicePdf } from './invoice-documents'
import { runIdempotently, type IdempotencyInput, type IdempotentResult } from './idempotency'
import { VENDOR_BILLING_START_DATE, VENDOR_BILLING_START_DATE_LABEL } from './constants'

interface LockedInvoice {
  id: string
  public_id: string
  billing_run_id: string | null
  vendor_id: string | null
  status: InvoiceStatus
  currency: string
  total_amount: number | string
  amount_paid: number | string
  balance_due: number | string
  due_date: string | null
  payment_terms_days: number | string
}

interface BookingInvoiceRow extends BillableBooking {
  status: string
  is_enquiry: number | boolean
  vendor_name: string | null
  vendor_contact_email: string | null
  vendor_contact_phone: string | null
  billing_name: string | null
  billing_email: string | null
  billing_address: string | null
  billing_abn: string | null
  billing_currency: string | null
  billing_terms_days: number | string | null
  billing_enabled: number | boolean | null
}

interface ConfirmationBooking extends BillableBooking {
  status: string
  is_enquiry: number | boolean
  invoice_on_confirmation: number | boolean
  confirmation_invoice_mode: ConfirmationInvoiceMode | null
}

const DIRECT_PAYMENT_TERMS = 14

function directRecipient(booking: BillableBooking) {
  return {
    name: booking.contact_name?.trim() || booking.contact_email,
    abn: '', email: booking.contact_email, phone: booking.contact_phone,
    address: null, paymentTermsDays: DIRECT_PAYMENT_TERMS,
  }
}

function lockConfirmationBooking(transaction: DbTransaction, bookingId: string) {
  return transaction.queryOne<ConfirmationBooking>(
    `SELECT b.*, (SELECT name FROM Vehicle WHERE id = b.vehicle_id) AS vehicle_name
     FROM Booking b WHERE b.id = ? FOR UPDATE`, [bookingId]
  )
}

export async function prepareConfirmationInvoice(bookingId: string, actor: string, reviewOnly = false) {
  return withTransaction(async transaction => {
    const booking = await lockConfirmationBooking(transaction, bookingId)
    if (!booking || !isDirectHire(booking) || !booking.invoice_on_confirmation || booking.status !== 'confirmed') {
      throw new BillingError('Confirm an opted-in direct hire before preparing its invoice', 409, 'confirmation_invoice_ineligible')
    }
    const existing = await transaction.queryOne<{ invoice_id: string }>(
      'SELECT invoice_id FROM InvoiceLine WHERE booking_claim = ? LIMIT 1', [bookingId]
    )
    if (existing) return { invoiceId: existing.invoice_id, automatic: false }
    if (readMoney(booking.total_cost) <= 0) throw new BillingError('Set a positive booking price before preparing the invoice', 409)
    if (!isInvoiceEmail(booking.contact_email)) throw new BillingError('Update the customer email before preparing the invoice', 409)
    const today = await databaseToday(transaction)
    const start = optionalIsoDate(booking.start_date.slice(0, 10), 'Booking start date') ?? today
    const normalDueDate = addDaysIso(today, DIRECT_PAYMENT_TERMS)
    const dueDate = start < today ? today : start < normalDueDate ? start : normalDueDate
    const invoice = await createInvoice(transaction, {
      actor, invoiceType: 'direct', creationSource: 'booking_confirmation',
      recipient: directRecipient(booking), bookings: [booking], dueDate,
    })
    const mode = reviewOnly ? 'review' : confirmationInvoiceMode(booking.confirmation_invoice_mode)
    await transaction.execute(
      'UPDATE Booking SET confirmation_invoice_mode = ?, confirmation_invoice_error = NULL WHERE id = ?', [mode, bookingId]
    )
    return { invoiceId: invoice.id, automatic: mode === 'automatic' }
  })
}

export async function isConfirmationInvoiceDraft(invoiceId: string): Promise<boolean> {
  const row = await queryOne<{ id: string }>(
    `SELECT i.id FROM Invoice i
     JOIN Booking b ON b.id = i.booking_id
     JOIN InvoiceLine line ON line.invoice_id = i.id AND line.booking_claim = b.id
     WHERE i.id = ? AND i.invoice_type = 'direct' AND i.status = 'draft'
       AND b.status IN ('confirmed', 'completed') AND b.invoice_on_confirmation = 1
       AND b.confirmation_invoice_mode IS NOT NULL AND b.is_enquiry = 0 AND b.vendor_id IS NULL
       AND (b.service_type = 'vehicle' OR b.service_type IS NULL) LIMIT 1`, [invoiceId]
  )
  return Boolean(row)
}

export async function lockConfirmationInvoiceForSend(transaction: DbTransaction, invoiceId: string, automatic: boolean) {
  const link = await transaction.queryOne<{ booking_id: string }>(
    'SELECT booking_id FROM Invoice WHERE id = ? AND invoice_type = \'direct\'', [invoiceId]
  )
  const booking = link?.booking_id && await lockConfirmationBooking(transaction, link.booking_id)
  if (!booking || !isDirectHire(booking) || !booking.invoice_on_confirmation || !booking.confirmation_invoice_mode
      || (booking.status !== 'confirmed' && (automatic || booking.status !== 'completed'))) {
    throw new BillingError('This booking no longer qualifies for confirmation invoicing', 409, 'confirmation_invoice_ineligible')
  }
  if (automatic) {
    const setting = await transaction.queryOne<{ value: string }>('SELECT value FROM Setting WHERE `key` = ?', [CONFIRMATION_INVOICE_SETTING])
    if (booking.confirmation_invoice_mode !== 'automatic' || confirmationInvoiceMode(setting?.value) !== 'automatic') {
      throw new BillingError('Automatic sending is off. Review and send the invoice from Admin.', 409, 'confirmation_invoice_review')
    }
  }
  const invoice = await lockInvoice(transaction, invoiceId)
  const snapshot = await transaction.queryOne<{ description: string; recipient_email: string; recipient_name: string }>(
    `SELECT l.description, i.recipient_email, i.recipient_name FROM InvoiceLine l JOIN Invoice i ON i.id = l.invoice_id
     WHERE l.invoice_id = ? AND l.booking_claim = ?`, [invoiceId, booking.id]
  )
  const recipient = directRecipient(booking)
  if (!snapshot || snapshot.description !== lineDescription(booking) || snapshot.recipient_email !== recipient.email
      || snapshot.recipient_name !== recipient.name || readMoney(invoice.total_amount) !== readMoney(booking.total_cost)
      || normaliseCurrency(invoice.currency) !== normaliseCurrency(booking.currency)) {
    throw new BillingError('The booking changed after this invoice was prepared. Review the linked invoice before sending.', 409, 'confirmation_invoice_changed')
  }
  return invoice
}

export async function issueConfirmationDraft(invoiceId: string, actor: string, automatic: boolean): Promise<void> {
  await withTransaction(async transaction => {
    const invoice = await lockConfirmationInvoiceForSend(transaction, invoiceId, automatic)
    if (automatic && invoice.status !== 'draft') {
      throw new BillingError('This invoice has already been handled. Review its send history.', 409, 'confirmation_invoice_review')
    }
    await issueLockedInvoice(transaction, invoice, actor)
  })
}

export interface PaymentResult {
  payment: {
    id: string
    amount: number
    currency: string
    payment_date: string
    method: string
    reference: string
  }
  invoice: {
    id: string
    public_id: string
    status: InvoiceStatus
    total_amount: number
    amount_paid: number
    balance_due: number
    paid_at: string | null
  }
}

function cleanText(value: unknown, maximum: number, fallback = ''): string {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'string') throw new BillingError('Invalid text value', 400)
  const text = value.trim()
  if (text.length > maximum) throw new BillingError(`Value must be ${maximum} characters or fewer`, 400)
  return text
}

async function lockInvoice(transaction: DbTransaction, invoiceId: string): Promise<LockedInvoice> {
  const invoice = await transaction.queryOne<LockedInvoice>(
    `SELECT id, public_id, billing_run_id, vendor_id, status, currency, total_amount,
            amount_paid, balance_due,
            DATE_FORMAT(due_date, '%Y-%m-%d') AS due_date,
            payment_terms_days
     FROM Invoice WHERE id = ? FOR UPDATE`,
    [invoiceId]
  )
  if (!invoice) throw new BillingError('Invoice not found', 404, 'invoice_not_found')
  return invoice
}

async function issueLockedInvoice(
  transaction: DbTransaction,
  invoice: LockedInvoice,
  actor: string,
  requestedIssueDate?: string | null,
  requestedDueDate?: string | null
): Promise<{ issueDate: string; dueDate: string }> {
  if (invoice.status !== 'draft') {
    if (['issued', 'part_paid', 'paid'].includes(invoice.status)) {
      const today = await databaseToday(transaction)
      return {
        issueDate: requestedIssueDate ?? today,
        dueDate: invoice.due_date ?? requestedDueDate ?? today,
      }
    }
    throw new BillingError('A void invoice cannot be issued', 409, 'invalid_invoice_transition')
  }
  if (readMoney(invoice.total_amount) <= 0) {
    throw new BillingError('An invoice with a zero total cannot be issued', 409, 'zero_invoice_total')
  }

  const today = await databaseToday(transaction)
  const issueDate = optionalIsoDate(requestedIssueDate, 'issue_date') ?? today
  const terms = Math.max(0, Math.min(365, Number(invoice.payment_terms_days) || 0))
  const dueDate =
    optionalIsoDate(requestedDueDate, 'due_date') ??
    invoice.due_date ??
    addDaysIso(issueDate, terms)
  if (dueDate < issueDate) {
    throw new BillingError('due_date cannot be before issue_date', 400, 'invalid_due_date')
  }

  await transaction.execute(
    `UPDATE Invoice
     SET status = 'issued', issue_date = ?, due_date = ?, issued_at = NOW(), updated_at = NOW()
     WHERE id = ?`,
    [issueDate, dueDate, invoice.id]
  )
  await captureIssuedInvoicePdf(transaction, invoice.id)
  invoice.status = 'issued'
  invoice.due_date = dueDate
  await addBillingEvent(transaction, {
    eventType: 'invoice_issued',
    actor,
    invoiceId: invoice.id,
    details: { issue_date: issueDate, due_date: dueDate },
  })
  return { issueDate, dueDate }
}

export async function createBookingInvoice(input: {
  actor: string
  bookingId: string
  dueDate?: string | null
  notes?: string | null
  idempotency: IdempotencyInput
}): Promise<IdempotentResult<CreatedInvoice>> {
  if (!input.bookingId) throw new BillingError('booking_id is required', 400)
  const dueDate = optionalIsoDate(input.dueDate, 'due_date')
  const notes = input.notes === undefined || input.notes === null
    ? null
    : cleanText(input.notes, 5000)

  return withTransaction(transaction =>
    runIdempotently(transaction, input.idempotency, async () => {
      if (dueDate) {
        const today = await databaseToday(transaction)
        if (dueDate < today) {
          throw new BillingError(
            'due_date cannot be before today for a new draft invoice',
            400,
            'invalid_due_date'
          )
        }
      }
      const booking = await transaction.queryOne<BookingInvoiceRow>(
        `SELECT b.id, b.public_id, b.vendor_id, b.status, b.is_enquiry,
                b.contact_name, b.contact_email, b.contact_phone,
                b.start_date, b.end_date, b.total_cost, b.currency,
                b.service_type, b.hire_type, vehicle.name AS vehicle_name,
                vendor.name AS vendor_name,
                vendor.contact_email AS vendor_contact_email,
                vendor.contact_phone AS vendor_contact_phone,
                vendor.billing_name, vendor.billing_email,
                vendor.billing_address, vendor.billing_abn,
                vendor.billing_currency, vendor.billing_terms_days,
                vendor.billing_enabled
         FROM Booking b
         LEFT JOIN Vehicle vehicle ON vehicle.id = b.vehicle_id
         LEFT JOIN Vendor vendor ON vendor.id = b.vendor_id
         WHERE b.id = ?
         FOR UPDATE`,
        [input.bookingId]
      )
      if (!booking) throw new BillingError('Booking not found', 404, 'booking_not_found')
      if (Boolean(booking.is_enquiry) || booking.status === 'cancelled') {
        throw new BillingError('This booking cannot be invoiced', 409, 'booking_not_billable')
      }
      if (booking.vendor_id && booking.status !== 'completed') {
        throw new BillingError(
          'A vendor booking must be completed before it can be invoiced',
          409,
          'vendor_booking_not_completed'
        )
      }
      if (booking.vendor_id && booking.start_date < VENDOR_BILLING_START_DATE) {
        throw new BillingError(
          `Vendor billing includes hires starting on or after ${VENDOR_BILLING_START_DATE_LABEL}`,
          409,
          'vendor_booking_before_billing_start'
        )
      }
      if (booking.vendor_id && !Boolean(booking.billing_enabled)) {
        throw new BillingError('Billing is disabled for this vendor', 409, 'vendor_billing_disabled')
      }
      if (booking.vendor_id &&
          normaliseCurrency(booking.currency) !== normaliseCurrency(booking.billing_currency)) {
        throw new BillingError(
          'Booking currency does not match the vendor billing currency',
          409,
          'vendor_billing_currency_mismatch'
        )
      }
      if (readMoney(booking.total_cost) <= 0) {
        throw new BillingError('Set a positive booking price before invoicing', 409, 'booking_needs_price')
      }
      const claimed = await transaction.queryOne<{ invoice_id: string }>(
        'SELECT invoice_id FROM InvoiceLine WHERE booking_claim = ? LIMIT 1',
        [booking.id]
      )
      if (claimed) {
        throw new BillingError(
          'An active invoice already exists for this booking',
          409,
          'booking_already_invoiced'
        )
      }

      const isVendorInvoice = Boolean(booking.vendor_id)
      const terms = Number(booking.billing_terms_days)
      const invoice = await createInvoice(transaction, {
        actor: input.actor,
        invoiceType: isVendorInvoice ? 'vendor' : 'direct',
        creationSource: isVendorInvoice ? 'vendor_single_booking' : 'direct_booking',
        vendorId: booking.vendor_id,
        recipient: isVendorInvoice
          ? {
              name: booking.billing_name?.trim() || booking.vendor_name || booking.contact_email,
              abn: booking.billing_abn || '',
              email: booking.billing_email?.trim() || booking.vendor_contact_email || '',
              phone: booking.vendor_contact_phone || '',
              address: booking.billing_address,
              paymentTermsDays: Number.isInteger(terms)
                ? Math.max(0, Math.min(365, terms))
                : 14,
            }
          : directRecipient(booking),
        bookings: [booking],
        dueDate,
        notes,
      })
      return { value: invoice, statusCode: 201, resourceId: invoice.id }
    })
  )
}

export async function updateInvoiceDraft(input: {
  actor: string
  invoiceId: string
  dueDate?: string | null
  notes?: string | null
}): Promise<void> {
  await withTransaction(async transaction => {
    const invoice = await lockInvoice(transaction, input.invoiceId)
    if (invoice.status !== 'draft') {
      throw new BillingError('Only draft invoices can be edited', 409, 'invoice_not_editable')
    }
    const dueDate = input.dueDate === undefined
      ? undefined
      : optionalIsoDate(input.dueDate, 'due_date')
    const notes = input.notes === undefined
      ? undefined
      : input.notes === null
        ? null
        : cleanText(input.notes, 5000)
    if (dueDate === undefined && notes === undefined) {
      throw new BillingError('No invoice changes were provided', 400)
    }
    if (dueDate) {
      const today = await databaseToday(transaction)
      if (dueDate < today) {
        throw new BillingError(
          'due_date cannot be before today for a draft invoice',
          400,
          'invalid_due_date'
        )
      }
    }
    const clauses = ['updated_at = NOW()']
    const values: unknown[] = []
    if (dueDate !== undefined) {
      clauses.push('due_date = ?')
      values.push(dueDate)
    }
    if (notes !== undefined) {
      clauses.push('notes = ?')
      values.push(notes)
    }
    values.push(invoice.id)
    await transaction.execute(`UPDATE Invoice SET ${clauses.join(', ')} WHERE id = ?`, values)
    await addBillingEvent(transaction, {
      eventType: 'invoice_updated',
      actor: input.actor,
      invoiceId: invoice.id,
      details: { due_date: dueDate, notes_updated: notes !== undefined },
    })
  })
}

export async function issueInvoice(input: {
  actor: string
  invoiceId: string
  issueDate?: string | null
  dueDate?: string | null
}): Promise<void> {
  await withTransaction(async transaction => {
    const invoice = await lockInvoice(transaction, input.invoiceId)
    await issueLockedInvoice(transaction, invoice, input.actor, input.issueDate, input.dueDate)
  })
}

export async function voidInvoice(input: {
  actor: string
  invoiceId: string
  reason?: string | null
}): Promise<void> {
  await withTransaction(async transaction => {
    const invoice = await lockInvoice(transaction, input.invoiceId)
    if (invoice.status === 'void') return
    if (invoice.status === 'paid' || invoice.status === 'part_paid' || readMoney(invoice.amount_paid) > 0) {
      throw new BillingError(
        'An invoice with payments cannot be voided; reverse or credit the payment first',
        409,
        'invoice_has_payments'
      )
    }
    if (!['draft', 'issued'].includes(invoice.status)) {
      throw new BillingError('Invoice cannot be voided from its current status', 409)
    }
    const pendingDelivery = await transaction.queryOne<{ id: string }>(
      `SELECT id FROM InvoiceDelivery WHERE invoice_id = ? AND status = 'sending'
       AND created_at >= DATE_SUB(NOW(3), INTERVAL 2 MINUTE) LIMIT 1`, [invoice.id]
    )
    if (pendingDelivery) throw new BillingError('Wait for the current invoice email attempt to finish before voiding it', 409)
    const reason = input.reason === undefined || input.reason === null
      ? ''
      : cleanText(input.reason, 1000)
    await transaction.execute(
      `UPDATE Invoice
       SET status = 'void', voided_at = NOW(), paid_at = NULL, updated_at = NOW()
       WHERE id = ?`,
      [invoice.id]
    )
    // Retain the historical booking link but release the unique active claim so
    // a replacement invoice can be created deliberately.
    await transaction.execute(
      'UPDATE InvoiceLine SET booking_claim = NULL WHERE invoice_id = ?',
      [invoice.id]
    )
    await addBillingEvent(transaction, {
      eventType: 'invoice_voided',
      actor: input.actor,
      invoiceId: invoice.id,
      details: { reason },
    })
  })
}

export async function deleteVoidedInvoice(input: {
  actor: string
  invoiceId: string
}): Promise<void> {
  await withTransaction(async transaction => {
    const invoice = await lockInvoice(transaction, input.invoiceId)
    if (invoice.status !== 'void') {
      throw new BillingError(
        'Only void invoices can be permanently deleted',
        409,
        'invoice_must_be_void'
      )
    }
    if (readMoney(invoice.amount_paid) > 0) {
      throw new BillingError(
        'An invoice with payments cannot be deleted',
        409,
        'invoice_has_payments'
      )
    }
    const allocation = await transaction.queryOne<{ id: string }>(
      'SELECT id FROM PaymentAllocation WHERE invoice_id = ? LIMIT 1 FOR UPDATE',
      [invoice.id]
    )
    if (allocation) {
      throw new BillingError(
        'An invoice with payment allocations cannot be deleted',
        409,
        'invoice_has_payments'
      )
    }
    const summary = await transaction.queryOne<{
      booking_count: number | string
      total_amount: number | string
    }>(
      `SELECT COUNT(*) AS booking_count, COALESCE(SUM(total_amount), 0) AS total_amount
       FROM InvoiceLine WHERE invoice_id = ?`,
      [invoice.id]
    )
    const bookingCount = Number(summary?.booking_count ?? 0)
    const totalAmount = readMoney(summary?.total_amount ?? 0)

    await transaction.execute('DELETE FROM Invoice WHERE id = ? AND status = \'void\'', [invoice.id])
    if (invoice.billing_run_id) {
      await transaction.execute(
        `UPDATE BillingRun
         SET invoice_count = GREATEST(invoice_count - 1, 0),
             booking_count = GREATEST(booking_count - ?, 0),
             total_amount = GREATEST(total_amount - ?, 0)
         WHERE id = ?`,
        [bookingCount, totalAmount, invoice.billing_run_id]
      )
    }
    await addBillingEvent(transaction, {
      eventType: 'invoice_deleted',
      actor: input.actor,
      billingRunId: invoice.billing_run_id,
      details: {
        deleted_invoice_id: invoice.id,
        deleted_invoice_public_id: invoice.public_id,
        booking_count: bookingCount,
        total_amount: totalAmount,
        currency: normaliseCurrency(invoice.currency),
      },
    })
  })
}

export async function recordInvoicePayment(input: {
  actor: string
  invoiceId: string
  amountCents?: unknown
  paymentDate?: string | null
  method?: unknown
  reference?: unknown
  notes?: unknown
  idempotency: IdempotencyInput
}): Promise<IdempotentResult<PaymentResult>> {
  return withTransaction(transaction =>
    runIdempotently(transaction, input.idempotency, async () => {
      const invoice = await lockInvoice(transaction, input.invoiceId)
      if (invoice.status === 'void') {
        throw new BillingError('Payments cannot be recorded against a void invoice', 409)
      }
      if (invoice.status === 'paid' || readMoney(invoice.balance_due) === 0) {
        throw new BillingError('Invoice is already paid', 409, 'invoice_already_paid')
      }

      const paymentDate = optionalIsoDate(input.paymentDate, 'payment_date') ?? await databaseToday(transaction)
      const balanceBefore = readMoney(invoice.balance_due, 'invoice balance')
      const amount = input.amountCents === undefined || input.amountCents === null
        ? balanceBefore
        : assertPositiveMoney(input.amountCents, 'amount_cents')
      if (amount > balanceBefore) {
        throw new BillingError(
          'Payment cannot exceed the outstanding invoice balance',
          409,
          'payment_exceeds_balance'
        )
      }
      const method = cleanText(input.method, 50, 'manual') || 'manual'
      const reference = cleanText(input.reference, 191)
      const notes = input.notes === undefined || input.notes === null
        ? null
        : cleanText(input.notes, 5000)

      if (invoice.status === 'draft') {
        await issueLockedInvoice(transaction, invoice, input.actor, paymentDate, null)
      }

      const paymentId = newId()
      await transaction.execute(
        `INSERT INTO Payment
           (id, vendor_id, amount, currency, payment_date, method, reference,
            notes, status, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?, NOW())`,
        [
          paymentId,
          invoice.vendor_id,
          amount,
          normaliseCurrency(invoice.currency),
          paymentDate,
          method,
          reference,
          notes,
          input.actor,
        ]
      )
      await transaction.execute(
        `INSERT INTO PaymentAllocation (id, payment_id, invoice_id, amount, created_at)
         VALUES (?, ?, ?, ?, NOW())`,
        [newId(), paymentId, invoice.id, amount]
      )

      const totalAmount = readMoney(invoice.total_amount, 'invoice total')
      const paidBefore = readMoney(invoice.amount_paid, 'amount paid')
      const amountPaid = paidBefore + amount
      const balanceDue = totalAmount - amountPaid
      const status: InvoiceStatus = balanceDue === 0 ? 'paid' : 'part_paid'
      await transaction.execute(
        `UPDATE Invoice
         SET amount_paid = ?, balance_due = ?, status = ?,
             paid_at = IF(? = 0, NOW(), NULL), updated_at = NOW()
         WHERE id = ?`,
        [amountPaid, balanceDue, status, balanceDue, invoice.id]
      )
      await addBillingEvent(transaction, {
        eventType: 'payment_recorded',
        actor: input.actor,
        invoiceId: invoice.id,
        paymentId,
        details: {
          amount,
          currency: normaliseCurrency(invoice.currency),
          payment_date: paymentDate,
          method,
          reference,
          balance_due: balanceDue,
        },
      })

      const result: PaymentResult = {
        payment: {
          id: paymentId,
          amount,
          currency: normaliseCurrency(invoice.currency),
          payment_date: paymentDate,
          method,
          reference,
        },
        invoice: {
          id: invoice.id,
          public_id: invoice.public_id,
          status,
          total_amount: totalAmount,
          amount_paid: amountPaid,
          balance_due: balanceDue,
          paid_at: balanceDue === 0 ? paymentDate : null,
        },
      }
      return { value: result, statusCode: 201, resourceId: paymentId }
    })
  )
}
