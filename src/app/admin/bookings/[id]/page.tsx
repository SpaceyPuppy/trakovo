import Link from 'next/link'
import { notFound } from 'next/navigation'
import { unstable_cache } from 'next/cache'
import { cache } from 'react'
import { queryOne, query } from '@/lib/db'
import { formatCurrency, formatDate } from '@/lib/utils'
import BookingStatusUpdater from '../BookingStatusUpdater'
import BookingDetailEditor from './BookingDetailEditor'
import BookingNotes from './BookingNotes'
import BookingDeleteButton from './BookingDeleteButton'
import DriverAssigner from './DriverAssigner'
import EnquiryManager from './EnquiryManager'
import BookingInvoiceSection from './BookingInvoiceSection'
import EditBookingDetails from './EditBookingDetails'
import { isDirectHire } from '@/lib/billing/confirmation-invoice-settings'
import type { Metadata } from 'next'

export const revalidate = 0

interface Props { params: Promise<{ id: string }> }

interface BookingDetailRow {
  id: string; public_id: string; status: string; hire_type: string; service_type: string | null;
  is_enquiry: number; enquiry_status: string | null; start_date: string; end_date: string; total_days: number;
  daily_rate: number; total_cost: number; contact_name: string | null;
  vehicle_id: string | null; revision: string; currency: string; trip_details: string | null;
  invoice_on_confirmation: number | boolean; confirmation_invoice_error: string | null;
  contact_email: string; contact_phone: string; driver_name: string | null;
  driver_dob: string | null; driver_licence_number: string | null;
  driver_licence_expiry: string | null; licence_verification_deferred: number;
  id_document_path: string | null;
  licence_document_path: string | null; driver_id: string | null;
  vendor_id: string | null;
  vendor_name: string | null; vendor_client_name: string | null;
  created_at: Date; vehicle_name: string | null;
}

interface BookingAuxiliaryRow {
  note_id: string | null
  note_text: string | null
  note_author: string | null
  note_created_at: Date | null
  invoice_id: string | null
  invoice_public_id: string | null
  invoice_status: string | null
  invoice_type: string | null
  invoice_balance_due: number | null
}

const getBooking = cache((id: string) => queryOne<BookingDetailRow>(
  `SELECT
     b.id,
     b.public_id,
     b.status,
     b.hire_type,
     b.service_type,
     b.vehicle_id,
     b.currency,
     b.trip_details,
     b.invoice_on_confirmation,
     b.confirmation_invoice_error,
     DATE_FORMAT(b.updated_at, '%Y-%m-%d %H:%i:%s.%f') AS revision,
     b.is_enquiry,
     b.enquiry_status,
     b.start_date,
     b.end_date,
     b.total_days,
     b.daily_rate,
     b.total_cost,
     b.contact_name,
     b.contact_email,
     b.contact_phone,
     b.driver_name,
     b.driver_dob,
     b.driver_licence_number,
     b.driver_licence_expiry,
     b.licence_verification_deferred,
     b.id_document_path,
     b.licence_document_path,
     b.driver_id,
     b.vendor_id,
     vnd.name AS vendor_name,
     vc.name AS vendor_client_name,
     b.created_at,
     v.name AS vehicle_name
   FROM Booking b
   LEFT JOIN Vehicle v ON b.vehicle_id = v.id
   LEFT JOIN Vendor vnd ON b.vendor_id = vnd.id
   LEFT JOIN VendorClient vc ON b.vendor_client_id = vc.id
   WHERE b.id = ?
   LIMIT 1`,
  [id]
))

// Driver choices change infrequently, while opening several booking tabs is a common
// workflow. A short shared cache removes one identical query from every detail page.
const getActiveDrivers = unstable_cache(
  () => query<{ id: string; name: string }>(
    'SELECT id, name FROM Driver WHERE is_active = 1 ORDER BY name ASC'
  ),
  ['admin-active-drivers'],
  { revalidate: 30 }
)

async function getBookingAuxiliaryData(id: string) {
  try {
    // The seed row keeps invoice data available even when a booking has no notes.
    // Joining both optional sections makes the normal detail path two SQL queries.
    return await query<BookingAuxiliaryRow>(
      `SELECT
         n.id AS note_id,
         n.text AS note_text,
         n.author AS note_author,
         n.created_at AS note_created_at,
         i.id AS invoice_id,
         i.public_id AS invoice_public_id,
         i.status AS invoice_status,
         i.invoice_type AS invoice_type,
         i.balance_due AS invoice_balance_due
       FROM (SELECT 1 AS seed) seed
       LEFT JOIN BookingNote n ON n.booking_id = ?
       LEFT JOIN InvoiceLine il ON il.booking_claim = ?
       LEFT JOIN Invoice i ON i.id = il.invoice_id
       ORDER BY n.created_at ASC`,
      [id, id]
    )
  } catch (error) {
    // Invoice is an optional module and may not have been deployed yet. Keep the
    // core booking page usable, and make a best effort to retain internal notes.
    console.error('[admin-booking-detail] Optional invoice data unavailable', error)
    try {
      const notes = await query<{
        id: string; text: string; author: string; created_at: Date
      }>(
        'SELECT id, text, author, created_at FROM BookingNote WHERE booking_id = ? ORDER BY created_at ASC',
        [id]
      )
      return notes.map((note) => ({
        note_id: note.id,
        note_text: note.text,
        note_author: note.author,
        note_created_at: note.created_at,
        invoice_id: null,
        invoice_public_id: null,
        invoice_status: null,
        invoice_type: null,
        invoice_balance_due: null,
      }))
    } catch (notesError) {
      console.error('[admin-booking-detail] Optional notes data unavailable', notesError)
      return []
    }
  }
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const params = await props.params;
  const booking = await getBooking(params.id)
  return { title: booking ? `Booking ${booking.public_id}` : 'Booking' }
}

export default async function BookingDetailPage(props: Props) {
  const params = await props.params;
  const booking = await getBooking(params.id)
  if (!booking) notFound()

  const [driversResult, auxiliaryResult, vehiclesResult] = await Promise.allSettled([
    getActiveDrivers(),
    getBookingAuxiliaryData(params.id),
    !booking.service_type || booking.service_type === 'vehicle'
      ? query<{ id: string; name: string }>(
        `SELECT id, name FROM Vehicle WHERE id = ? OR (is_available = 1 AND (? <> 'dry-hire' OR hire_modes = 'both')) ORDER BY name`,
        [booking.vehicle_id, booking.hire_type]
      )
      : Promise.resolve([]),
  ])
  const vehicles = vehiclesResult.status === 'fulfilled' ? vehiclesResult.value : []
  if (vehiclesResult.status === 'rejected') {
    console.error('[admin-booking-detail] Vehicle choices unavailable', vehiclesResult.reason)
  }
  const activeDrivers = driversResult.status === 'fulfilled' ? driversResult.value : []
  if (driversResult.status === 'rejected') {
    console.error('[admin-booking-detail] Driver choices unavailable', driversResult.reason)
  }
  const auxiliaryRows = auxiliaryResult.status === 'fulfilled' ? auxiliaryResult.value : []
  if (auxiliaryResult.status === 'rejected') {
    console.error('[admin-booking-detail] Optional booking data unavailable', auxiliaryResult.reason)
  }
  const notes = auxiliaryRows
    .filter((row): row is BookingAuxiliaryRow & { note_id: string; note_text: string; note_author: string; note_created_at: Date } => (
      row.note_id !== null && row.note_text !== null && row.note_author !== null && row.note_created_at !== null
    ))
    .map((row) => ({
      id: row.note_id,
      text: row.note_text,
      author: row.note_author,
      created_at: row.note_created_at,
    }))
  const invoiceRow = auxiliaryRows.find((row) => row.invoice_id !== null)
  const invoice = invoiceRow?.invoice_id && invoiceRow.invoice_public_id && invoiceRow.invoice_status && invoiceRow.invoice_type
    ? {
        id: invoiceRow.invoice_id,
        public_id: invoiceRow.invoice_public_id,
        status: invoiceRow.invoice_status,
        invoice_type: invoiceRow.invoice_type,
        balance_due: Number(invoiceRow.invoice_balance_due ?? 0),
      }
    : null

  const isDryHire = booking.hire_type === 'dry-hire'
  const isEnquiry = Boolean(booking.is_enquiry)
  const customerName = booking.contact_name ?? booking.vendor_client_name ?? booking.driver_name ?? '—'

  const bookingTitle = booking.service_type === 'taxi'
    ? 'Taxi request'
    : booking.service_type === 'cpv'
      ? 'CPV service'
      : (booking.vehicle_name ?? 'Vehicle booking')

  const idDocUrl = booking.id_document_path ? `/api/uploads/${booking.id_document_path}` : null
  const licDocUrl = booking.licence_document_path ? `/api/uploads/${booking.licence_document_path}` : null

  return (
    <div className="max-w-[860px] px-5 py-8 md:px-10 md:py-10">
      {/* Back */}
      <Link href="/admin/bookings" className="inline-flex items-center gap-1.5 text-[13px] text-ink-3 hover:text-ink transition-colors mb-7">
        ← Back to Bookings
      </Link>

      {/* Header */}
      <div className="flex items-start justify-between gap-4 mb-8 flex-wrap">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <p className="font-mono font-bold text-accent text-[15px]">{booking.public_id}</p>
            {isEnquiry && (
              <span className="bg-purple-50 text-purple-700 border border-purple-200 text-[11px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wide">
                Enquiry
              </span>
            )}
          </div>
          <h1 className="font-display font-bold text-[26px] tracking-tight">{bookingTitle}</h1>
          <p className="text-[13px] text-ink-3 mt-0.5 capitalize">
            {booking.vendor_name ? `Vendor booking · ${booking.vendor_name}` : (booking.service_type === 'taxi' ? 'Taxi' : booking.hire_type.replace('-', ' '))} · Submitted {new Date(booking.created_at instanceof Date ? booking.created_at : String(booking.created_at)).toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' })}
          </p>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <BookingStatusUpdater bookingId={booking.id} currentStatus={booking.status} />
          <BookingDeleteButton bookingId={booking.id} />
        </div>
      </div>

      <div className="space-y-5">
        <EditBookingDetails booking={booking} vehicles={vehicles} vehicleChoicesAvailable={vehiclesResult.status === 'fulfilled'} hasInvoice={Boolean(invoice)} canChooseConfirmationInvoice={isDirectHire(booking)} />
        {/* Enquiry management */}
        {isEnquiry && (
          <EnquiryManager
            bookingId={booking.id}
            vehicleName={booking.vehicle_name ?? 'Vehicle'}
            enquiryStatus={booking.enquiry_status ?? 'new'}
          />
        )}

        {/* Booking summary */}
        <section className="bg-white border border-border rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 bg-bg border-b border-border">
            <p className="text-[11px] font-bold text-ink-4 uppercase tracking-wider">Booking Details</p>
          </div>
          <div className="px-5 py-5 grid grid-cols-2 md:grid-cols-3 gap-5">
            <Info label="Hire Type" value={isDryHire ? 'Dry Hire (Self-Drive)' : 'Chauffeured Hire'} />
            <Info label="Start Date" value={formatDate(booking.start_date, { day: 'numeric', month: 'short', year: 'numeric' })} />
            <Info label="End Date" value={formatDate(booking.end_date, { day: 'numeric', month: 'short', year: 'numeric' })} />
            <Info label="Duration" value={`${booking.total_days} day${booking.total_days !== 1 ? 's' : ''}`} />
            <Info label="Daily Rate" value={formatCurrency(booking.daily_rate / 100)} />
            <Info label="Total Cost" value={formatCurrency(booking.total_cost / 100)} accent />
          </div>
        </section>

        {/* Contact / Driver */}
        <section className="bg-white border border-border rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 bg-bg border-b border-border flex items-center justify-between">
            <p className="text-[11px] font-bold text-ink-4 uppercase tracking-wider">
              {booking.vendor_name ? 'Vendor contact' : (isDryHire ? 'Driver Details' : 'Contact Details')}
            </p>
            <div className="flex gap-2">
              <a
                href={`mailto:${booking.contact_email}?subject=Re: Booking ${booking.public_id}`}
                className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-accent border border-accent/30 bg-accent-bg px-2.5 py-1 rounded-[5px] hover:bg-accent hover:text-white transition-all"
              >
                ✉ Email
              </a>
              <a
                href={`tel:${booking.contact_phone}`}
                className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-ink-2 border border-border bg-white px-2.5 py-1 rounded-[5px] hover:border-ink hover:text-ink transition-all"
              >
                📞 Call
              </a>
            </div>
          </div>
          <div className="px-5 py-5 grid grid-cols-2 md:grid-cols-3 gap-5">
            {booking.vendor_name && <Info label="Vendor" value={booking.vendor_name} />}
            <Info label={booking.vendor_name ? 'Contact / client' : 'Name'} value={customerName} />
            <Info label="Email" value={booking.contact_email} />
            <Info label="Phone" value={booking.contact_phone} />
            {isDryHire && booking.driver_dob && <Info label="Date of Birth" value={booking.driver_dob} />}
            {isDryHire && booking.driver_licence_number && <Info label="Licence Number" value={booking.driver_licence_number} />}
            {isDryHire && booking.driver_licence_expiry && <Info label="Licence Expiry" value={booking.driver_licence_expiry} />}
            {isDryHire && Boolean(booking.licence_verification_deferred) && (
              <Info label="Licence Verification" value="Customer will provide licence on the day of hire" />
            )}
          </div>
          {(idDocUrl || licDocUrl) && (
            <div className="px-5 pb-5 flex gap-4">
              {idDocUrl && (
                <a href={idDocUrl} target="_blank" rel="noreferrer"
                  className="text-[13px] font-semibold text-accent hover:underline flex items-center gap-1.5">
                  📎 View ID Document
                </a>
              )}
              {licDocUrl && (
                <a href={licDocUrl} target="_blank" rel="noreferrer"
                  className="text-[13px] font-semibold text-accent hover:underline flex items-center gap-1.5">
                  📎 View Licence Scan
                </a>
              )}
            </div>
          )}
        </section>

        {/* Driver assignment */}
        <section className="bg-white border border-border rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 bg-bg border-b border-border">
            <p className="text-[11px] font-bold text-ink-4 uppercase tracking-wider">Assigned Driver</p>
          </div>
          <div className="px-5 py-4">
            <DriverAssigner
              bookingId={booking.id}
              drivers={activeDrivers}
              currentDriverId={booking.driver_id ?? null}
            />
          </div>
        </section>

        {/* Pricing editor + customer email */}
        <BookingDetailEditor
          key={`${booking.daily_rate}-${booking.total_cost}`}
          bookingId={booking.id}
          publicId={booking.public_id}
          vehicleName={booking.vehicle_name ?? '—'}
          totalDays={booking.total_days}
          currentDailyRate={booking.daily_rate / 100}
          currentTotalCost={booking.total_cost / 100}
          customerEmail={booking.contact_email}
          customerName={customerName}
        />

        {/* Invoice */}
        <BookingInvoiceSection
          bookingId={booking.id}
          bookingStatus={booking.status}
          bookingStartDate={booking.start_date}
          vendorId={booking.vendor_id}
          invoice={invoice}
          invoiceRequested={Boolean(booking.invoice_on_confirmation)}
          confirmationError={booking.confirmation_invoice_error}
        />

        {/* Internal notes */}
        <BookingNotes
          bookingId={booking.id}
          initialNotes={notes.map(n => ({
            id: n.id,
            text: n.text,
            author: n.author,
            created_at: n.created_at instanceof Date ? n.created_at.toISOString() : String(n.created_at),
          }))}
        />
      </div>
    </div>
  )
}

function Info({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div>
      <p className="text-[10.5px] font-semibold text-ink-4 uppercase tracking-wider mb-0.5">{label}</p>
      <p className={`font-medium text-[14px] ${accent ? 'text-accent font-bold text-[16px]' : 'text-ink'}`}>{value}</p>
    </div>
  )
}
