import { NextResponse } from 'next/server'
import { getAdminSession } from '@/lib/auth'
import { getInvoicePdf } from '@/lib/billing/invoice-documents'
import { billingErrorResponse } from '@/lib/billing/errors'

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  if (!await getAdminSession()) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  try {
    const { id } = await context.params
    const { number, pdf } = await getInvoicePdf(id)
    return new Response(new Uint8Array(pdf), { headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${number.replace(/[^a-z0-9-]/gi, '_')}.pdf"`,
      'Cache-Control': 'private, no-store',
    } })
  } catch (error) {
    return billingErrorResponse(error)
  }
}
