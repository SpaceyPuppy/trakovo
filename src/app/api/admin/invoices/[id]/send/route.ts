import { NextResponse } from 'next/server'
import { getAdminSession } from '@/lib/auth'
import { getInvoiceEmailPreview } from '@/lib/billing/invoice-documents'
import { deliverInvoice, listInvoiceDeliveries } from '@/lib/billing/invoice-delivery'
import { billingErrorResponse, readBillingJsonObject } from '@/lib/billing/errors'
import { isConfirmationInvoiceDraft } from '@/lib/billing/ledger'

type Context = { params: Promise<{ id: string }> }

export async function GET(_request: Request, context: Context) {
  if (!await getAdminSession()) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  try {
    const { id } = await context.params
    const draft = await isConfirmationInvoiceDraft(id)
    const [email, history] = await Promise.all([getInvoiceEmailPreview(id, draft), listInvoiceDeliveries(id)])
    return NextResponse.json({ email, history, draft }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    return billingErrorResponse(error)
  }
}

export async function POST(request: Request, context: Context) {
  const session = await getAdminSession()
  if (!session) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  try {
    const { id } = await context.params
    const body = await readBillingJsonObject(request)
    await deliverInvoice(id, session.username, body, body.issue_draft === true ? 'review' : 'issued')
    return NextResponse.json({ ok: true })
  } catch (error) {
    return billingErrorResponse(error)
  }
}
