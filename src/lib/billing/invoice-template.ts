export const invoiceFields = ['customer_name', 'booking_reference', 'invoice_number', 'amount_due', 'due_date', 'business_name'] as const

export interface InvoiceTemplates {
  pdf: {
    accent: string
    logo: boolean
    issuerContact: boolean
    serviceDates: boolean
    unitPrice: boolean
    taxColumn: boolean
    paymentInstructions: string
    footer: string
  }
  email: { subject: string; body: string }
}

export const invoiceTemplateKey = 'invoice_templates'
export const defaultInvoiceTemplates: InvoiceTemplates = {
  pdf: {
    accent: '#245270', logo: true, issuerContact: true, serviceDates: true, unitPrice: true, taxColumn: true,
    paymentInstructions: '', footer: '',
  },
  email: {
    subject: 'Invoice {{invoice_number}} from {{business_name}}',
    body: 'Hi {{customer_name}},\n\nPlease find invoice {{invoice_number}} attached. The balance is {{amount_due}} and the invoice due date is {{due_date}}.\n\nThank you,\n{{business_name}}',
  },
}

export type InvoiceFieldValues = Record<typeof invoiceFields[number], string>
export const sampleInvoiceFields: InvoiceFieldValues = {
  customer_name: 'Sam Taylor', booking_reference: 'VHB-0001', invoice_number: 'INV-0001',
  amount_due: '$220.00', due_date: '15 Dec 2026', business_name: 'Your business',
}

export function fillInvoiceTemplate(text: string, values: InvoiceFieldValues): string {
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, key: string) => invoiceFields.includes(key as keyof InvoiceFieldValues)
    ? values[key as keyof InvoiceFieldValues] : whole)
}

export function validateInvoiceTemplates(input: unknown): InvoiceTemplates | null {
  const { pdf, email } = (input ?? {}) as Partial<InvoiceTemplates>
  if (!pdf || !email || typeof pdf.accent !== 'string' || !/^#[\da-f]{6}$/i.test(pdf.accent)) return null
  for (const value of [pdf.logo, pdf.issuerContact, pdf.serviceDates, pdf.unitPrice, pdf.taxColumn]) {
    if (typeof value !== 'boolean') return null
  }
  for (const value of [pdf.paymentInstructions, pdf.footer, email.subject, email.body]) {
    if (typeof value !== 'string' || value.length > 5000) return null
    for (const match of value.matchAll(/\{\{\s*(\w+)\s*\}\}/g)) {
      if (!invoiceFields.includes(match[1] as keyof InvoiceFieldValues)) return null
    }
  }
  if (!email.subject.trim() || email.subject.length > 250 || /[\r\n]/.test(email.subject) || !email.body.trim()) return null
  return {
    pdf: {
      accent: pdf.accent, logo: pdf.logo, issuerContact: pdf.issuerContact, serviceDates: pdf.serviceDates,
      unitPrice: pdf.unitPrice, taxColumn: pdf.taxColumn, paymentInstructions: pdf.paymentInstructions, footer: pdf.footer,
    },
    email: { subject: email.subject.trim(), body: email.body },
  }
}
