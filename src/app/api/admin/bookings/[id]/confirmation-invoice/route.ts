import { NextResponse } from 'next/server'
import { getAdminSession } from '@/lib/auth'
import { BillingError, billingErrorResponse } from '@/lib/billing/errors'
import { prepareConfirmationInvoice } from '@/lib/billing/ledger'
import { recordConfirmationInvoiceError } from '@/lib/billing/confirmation-invoicing'

export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await getAdminSession()
  if (!session) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  const { id } = await context.params
  try {
    const { invoiceId } = await prepareConfirmationInvoice(id, session.username, true)
    return NextResponse.json({ invoiceId })
  } catch (error) {
    if (!(error instanceof BillingError && error.code === 'confirmation_invoice_ineligible')) await recordConfirmationInvoiceError(id, error)
    return billingErrorResponse(error)
  }
}
