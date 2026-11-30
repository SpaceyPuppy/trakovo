import { after, NextResponse } from 'next/server'
import { getAdminSession } from '@/lib/auth'
import { AdminBookingMutationError, editAdminBookingDetails, runBookingMutationSideEffects } from '@/lib/admin-booking-mutations'
import { BookingValidationError } from '@/lib/booking-availability'

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await getAdminSession()
  if (!session) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  const { id } = await context.params
  try {
    const body: unknown = await request.json().catch(() => null)
    const { warnings, sync } = await editAdminBookingDetails(id, body, session.username)
    if (sync) after(() => runBookingMutationSideEffects({ bookingId: id, calendar: 'sync', sendConfirmation: false }))
    return NextResponse.json({ ok: true, warnings })
  } catch (error) {
    if (error instanceof AdminBookingMutationError || error instanceof BookingValidationError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    console.error('[admin-booking] detail edit failed', error)
    return NextResponse.json({ error: 'Booking details could not be saved' }, { status: 500 })
  }
}
