import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import { query, queryOne, withTransaction, type DbTransaction } from '@/lib/db'
import { resolveUploadPath } from '@/lib/uploads'
import { formatCurrencyCents } from '@/lib/utils'
import { normaliseCurrency, readMoney } from './core'
import { BillingError } from './errors'
import { renderInvoicePdf, type InvoicePdfData } from './invoice-pdf'
import { defaultInvoiceTemplates, fillInvoiceTemplate, invoiceTemplateKey, sampleInvoiceFields, validateInvoiceTemplates, type InvoiceFieldValues, type InvoiceTemplates } from './invoice-template'

const settingsKeys = [invoiceTemplateKey, 'billing_invoice_footer', 'logo_path', 'billing_legal_name', 'billing_abn', 'billing_email', 'billing_phone', 'billing_address']
const readDb = { query, queryOne }
type Reader = Pick<DbTransaction, 'query' | 'queryOne'>

interface DocumentInvoice {
  id: string; public_id: string; status: string; currency: string; issue_date: string | null; due_date: string | null;
  issuer_name: string; issuer_abn: string; issuer_email: string; issuer_phone: string; issuer_address: string | null;
  recipient_name: string; recipient_abn: string; recipient_email: string; recipient_phone: string; recipient_address: string | null;
  subtotal_amount: number | string; tax_amount: number | string; total_amount: number | string; balance_due: number | string;
  tax_mode: string; notes: string | null;
}

interface DocumentLine {
  description: string; service_start: string; service_end: string; quantity: number;
  unit_amount: number | string; tax_amount: number | string; total_amount: number | string; booking_public_id: string | null;
}

interface DocumentRow extends DocumentInvoice { pdf_document: Buffer | null }

async function loadInvoiceSettings(db: Reader) {
  const rows = await db.query<{ key: string; value: string }>(
    `SELECT \`key\`, value FROM Setting WHERE \`key\` IN (${settingsKeys.map(() => '?').join(', ')})`, settingsKeys
  )
  const settings = Object.fromEntries(rows.map(row => [row.key, row.value]))
  let saved: InvoiceTemplates | null = null
  try { saved = validateInvoiceTemplates(JSON.parse(settings[invoiceTemplateKey] ?? 'null')) } catch { /* use defaults */ }
  const templates = saved ?? {
    ...defaultInvoiceTemplates,
    pdf: { ...defaultInvoiceTemplates.pdf, paymentInstructions: settings.billing_invoice_footer ?? '' },
  }
  return { templates, settings }
}

export async function getInvoiceTemplates(): Promise<InvoiceTemplates> {
  return (await loadInvoiceSettings(readDb)).templates
}

async function readLogo(file: string | undefined): Promise<Buffer | undefined> {
  if (!file) return
  const { fullPath, uploadDir } = resolveUploadPath(file)
  const relative = path.relative(uploadDir, fullPath)
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return
  try {
    if ((await stat(fullPath)).size > 8 * 1024 * 1024) return
    return await sharp(await readFile(fullPath), { limitInputPixels: 20_000_000 })
      .resize({ width: 440, height: 145, fit: 'inside' }).png().toBuffer()
  } catch {
    return undefined
  }
}

function textDate(value: string | null): string {
  if (!value) return ''
  const date = new Date(`${value.slice(0, 10)}T00:00:00Z`)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

function accountLines(name: string, abn?: string | null, address?: string | null, email?: string | null, phone?: string | null): string[] {
  return [name, abn && `ABN ${abn}`, address, email, phone].filter((value): value is string => Boolean(value))
}

const invoiceSelect = `SELECT id, public_id, status, currency, issuer_name, issuer_abn, issuer_email, issuer_phone, issuer_address,
  recipient_name, recipient_abn, recipient_email, recipient_phone, recipient_address,
  DATE_FORMAT(issue_date, '%Y-%m-%d') AS issue_date, DATE_FORMAT(due_date, '%Y-%m-%d') AS due_date,
  subtotal_amount, tax_amount, total_amount, balance_due, tax_mode, notes, pdf_document
  FROM Invoice WHERE id = ?`

async function loadLines(db: Reader, invoiceId: string): Promise<DocumentLine[]> {
  return db.query<DocumentLine>(
    `SELECT l.description, DATE_FORMAT(l.service_start, '%Y-%m-%d') AS service_start,
      DATE_FORMAT(l.service_end, '%Y-%m-%d') AS service_end, l.quantity, l.unit_amount, l.tax_amount, l.total_amount,
      b.public_id AS booking_public_id FROM InvoiceLine l LEFT JOIN Booking b ON l.booking_id = b.id
      WHERE l.invoice_id = ? ORDER BY l.sort_order, l.id`, [invoiceId]
  )
}

function fieldValues(invoice: DocumentInvoice, refs: string[], amount = invoice.balance_due): InvoiceFieldValues {
  const references = [...new Set(refs)]
  return {
    customer_name: invoice.recipient_name,
    booking_reference: references.length > 5 ? `${references.slice(0, 5).join(', ')} and ${references.length - 5} more` : references.join(', '),
    invoice_number: invoice.public_id, amount_due: formatCurrencyCents(readMoney(amount), normaliseCurrency(invoice.currency)),
    due_date: textDate(invoice.due_date), business_name: invoice.issuer_name,
  }
}

async function renderDocument(db: Reader, invoice: DocumentInvoice): Promise<Buffer> {
  const lines = await loadLines(db, invoice.id)
  const { templates: { pdf }, settings } = await loadInvoiceSettings(db)
  const logo = pdf.logo ? await readLogo(settings.logo_path) : undefined
  const fields = fieldValues(invoice, lines.flatMap(line => line.booking_public_id ?? []), invoice.total_amount)
  const currency = normaliseCurrency(invoice.currency)
  const money = (cents: number | string) => formatCurrencyCents(readMoney(cents), currency)
  const taxable = invoice.tax_mode === 'inclusive'
  const totals: InvoicePdfData['totals'] = [['Subtotal', money(invoice.subtotal_amount)]]
  if (taxable) totals.push(['GST', money(invoice.tax_amount)])
  totals.push(['Invoice total', money(invoice.total_amount)])
  return renderInvoicePdf({
    number: invoice.public_id, currency, issueDate: textDate(invoice.issue_date), dueDate: fields.due_date,
    draft: invoice.status === 'draft', void: invoice.status === 'void', taxable,
    issuer: pdf.issuerContact
      ? accountLines(invoice.issuer_name, invoice.issuer_abn, invoice.issuer_address, invoice.issuer_email, invoice.issuer_phone)
      : accountLines(invoice.issuer_name, invoice.issuer_abn, invoice.issuer_address),
    recipient: accountLines(invoice.recipient_name, invoice.recipient_abn, invoice.recipient_address, invoice.recipient_email, invoice.recipient_phone),
    lines: lines.map(line => ({
      label: `${line.description}${Number(line.quantity) > 1 ? ` × ${line.quantity}` : ''}`,
      dates: line.service_start === line.service_end ? textDate(line.service_start) : `${textDate(line.service_start)} – ${textDate(line.service_end)}`,
      unit: money(line.unit_amount), tax: money(line.tax_amount), total: money(line.total_amount),
    })),
    totals, notes: invoice.notes ?? '',
    paymentInstructions: invoice.status === 'void' ? '' : fillInvoiceTemplate(pdf.paymentInstructions, fields),
    footer: fillInvoiceTemplate(pdf.footer, fields),
  }, pdf, logo)
}

/** Called while the invoice row is locked, in the same transaction as issue. */
export async function captureIssuedInvoicePdf(transaction: DbTransaction, invoiceId: string): Promise<void> {
  const invoice = await transaction.queryOne<DocumentRow>(invoiceSelect, [invoiceId])
  if (!invoice) throw new BillingError('Invoice not found', 404)
  if (invoice.pdf_document) return
  const pdf = await renderDocument(transaction, invoice)
  await transaction.execute('UPDATE Invoice SET pdf_document = ? WHERE id = ?', [pdf, invoiceId])
}

export async function getInvoicePdf(invoiceId: string): Promise<{ number: string; pdf: Buffer }> {
  return withTransaction(async transaction => {
    const invoice = await transaction.queryOne<DocumentRow>(`${invoiceSelect} FOR UPDATE`, [invoiceId])
    if (!invoice) throw new BillingError('Invoice not found', 404)
    // Legacy issued records acquire their snapshot on first use. Draft and void previews are generated on demand.
    const useSnapshot = !['draft', 'void'].includes(invoice.status)
    const pdf = useSnapshot && invoice.pdf_document ? invoice.pdf_document : await renderDocument(transaction, invoice)
    if (useSnapshot && !invoice.pdf_document) await transaction.execute('UPDATE Invoice SET pdf_document = ? WHERE id = ?', [pdf, invoiceId])
    return { number: invoice.public_id, pdf }
  })
}

export async function getInvoiceEmailPreview(invoiceId: string, allowDraft = false) {
  const invoice = await queryOne<DocumentInvoice>(
    `SELECT id, public_id, status, currency, issuer_name, recipient_name, recipient_email, balance_due,
      DATE_FORMAT(due_date, '%Y-%m-%d') AS due_date FROM Invoice WHERE id = ?`, [invoiceId]
  )
  if (!invoice) throw new BillingError('Invoice not found', 404)
  if (!['issued', 'part_paid', 'paid'].includes(invoice.status) && !(allowDraft && invoice.status === 'draft')) {
    throw new BillingError('Issue this invoice before emailing it', 409)
  }
  const [templates, lines] = await Promise.all([getInvoiceTemplates(), loadLines(readDb, invoiceId)])
  const fields = fieldValues(invoice, lines.flatMap(line => line.booking_public_id ?? []))
  return {
    recipient: invoice.recipient_email,
    subject: fillInvoiceTemplate(templates.email.subject, fields).replace(/[\r\n]+/g, ' ').slice(0, 512),
    message: fillInvoiceTemplate(templates.email.body, fields),
  }
}

export async function renderInvoiceSample(pdf: InvoiceTemplates['pdf']): Promise<Buffer> {
  const { settings } = await loadInvoiceSettings(readDb)
  const values = { ...sampleInvoiceFields, business_name: settings.billing_legal_name || sampleInvoiceFields.business_name }
  return renderInvoicePdf({
    number: values.invoice_number, currency: 'AUD', issueDate: '1 Dec 2026', dueDate: values.due_date, draft: false, void: false, taxable: true,
    issuer: accountLines(values.business_name, settings.billing_abn, settings.billing_address,
      pdf.issuerContact ? settings.billing_email : undefined, pdf.issuerContact ? settings.billing_phone : undefined),
    recipient: [values.customer_name, 'sam@example.com'],
    lines: [{ label: `Vehicle hire · ${values.booking_reference}`, dates: '10 Dec 2026', unit: '$220.00', tax: '$20.00', total: '$220.00' }],
    totals: [['Subtotal', '$200.00'], ['GST', '$20.00'], ['Invoice total', '$220.00']], notes: '',
    paymentInstructions: fillInvoiceTemplate(pdf.paymentInstructions, values), footer: fillInvoiceTemplate(pdf.footer, values),
  }, pdf, pdf.logo ? await readLogo(settings.logo_path) : undefined)
}
