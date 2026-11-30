import { NextResponse } from 'next/server'
import { getAdminSession } from '@/lib/auth'
import { renderInvoiceSample } from '@/lib/billing/invoice-documents'
import { invoiceTemplateKey, validateInvoiceTemplates } from '@/lib/billing/invoice-template'
import { billingErrorResponse, BillingError, readBillingJsonObject } from '@/lib/billing/errors'
import { upsertSettings } from '@/lib/settings'

async function getTemplates(request: Request) {
  const templates = validateInvoiceTemplates(await readBillingJsonObject(request))
  if (!templates) throw new BillingError('Review the template fields. Use the listed variables and complete the email subject and body.', 400)
  return templates
}

export async function PUT(request: Request) {
  if (!await getAdminSession()) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  try {
    const templates = await getTemplates(request)
    const encoded = JSON.stringify(templates)
    if (Buffer.byteLength(encoded) > 65_535) throw new BillingError('The saved templates are too long', 400)
    await upsertSettings([[invoiceTemplateKey, encoded]])
    return NextResponse.json({ ok: true })
  } catch (error) {
    return billingErrorResponse(error)
  }
}

export async function POST(request: Request) {
  if (!await getAdminSession()) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  try {
    const { pdf } = await getTemplates(request)
    const preview = await renderInvoiceSample(pdf)
    return new Response(new Uint8Array(preview), { headers: { 'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    return billingErrorResponse(error)
  }
}
