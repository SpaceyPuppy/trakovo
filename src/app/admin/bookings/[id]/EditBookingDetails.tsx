'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { emptyTripLeg, readTripDetails } from '@/lib/booking-trip-details'
import { formatCurrencyCents } from '@/lib/utils'
import type { TripLeg } from '@/types'

interface Props {
  booking: {
    id: string; revision: string; vehicle_id: string | null; service_type: string | null; hire_type: string;
    start_date: string; end_date: string; contact_name: string | null; contact_email: string;
    contact_phone: string; driver_name: string | null; trip_details: string | null;
    daily_rate: number; total_cost: number; currency: string;
    invoice_on_confirmation: number | boolean;
  }
  vehicles: { id: string; name: string }[]
  vehicleChoicesAvailable: boolean
  hasInvoice: boolean
  canChooseConfirmationInvoice: boolean
}

const fieldClass = 'mt-1 block w-full rounded-md border border-border px-3 py-2 text-sm text-ink'
type TripForm = { legs: TripLeg[]; tripPurpose: string; passengerCount: string }
  | { pickup: string; destination: string }
  | { notes: string }

export default function EditBookingDetails({ booking, vehicles, vehicleChoicesAvailable, hasInvoice, canChooseConfirmationInvoice }: Props) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [warnings, setWarnings] = useState<string[]>([])
  const [revision, setRevision] = useState(booking.revision)
  const [invoiceRequested, setInvoiceRequested] = useState(Boolean(booking.invoice_on_confirmation))
  const original = {
    vehicle_id: booking.vehicle_id ?? '', start_date: booking.start_date.slice(0, 10), end_date: booking.end_date.slice(0, 10),
    contact_name: booking.contact_name ?? '', contact_email: booking.contact_email, contact_phone: booking.contact_phone,
    driver_name: booking.driver_name ?? '',
  }
  const [fields, setFields] = useState(original)
  const { data, legs, structured } = readTripDetails(booking.trip_details)
  const taxi = booking.service_type === 'taxi'
  const scheduled = !taxi && (structured || (!booking.trip_details && booking.hire_type === 'chauffeured'))
  const initialTrip: TripForm = scheduled ? {
    legs, tripPurpose: typeof data.tripPurpose === 'string' ? data.tripPurpose : '',
    passengerCount: typeof data.passengerCount === 'string' || typeof data.passengerCount === 'number' ? String(data.passengerCount) : '',
  } : taxi && (structured || !booking.trip_details) ? {
    pickup: typeof data.pickup === 'string' ? data.pickup : '',
    destination: typeof data.destination === 'string' ? data.destination : '',
  } : { notes: booking.trip_details ?? '' }
  const [trip, setTrip] = useState<TripForm>(initialTrip)
  const [changePrice, setChangePrice] = useState(false)
  const [rate, setRate] = useState((booking.daily_rate / 100).toFixed(2))
  const [total, setTotal] = useState((booking.total_cost / 100).toFixed(2))

  function startEdit() {
    setRevision(booking.revision)
    setInvoiceRequested(Boolean(booking.invoice_on_confirmation))
    setFields(original)
    setTrip(initialTrip)
    setChangePrice(false)
    setRate((booking.daily_rate / 100).toFixed(2))
    setTotal((booking.total_cost / 100).toFixed(2))
    setWarnings([])
    setError('')
    setOpen(true)
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (revision !== booking.revision) {
      setError('This booking changed. Close and reopen the editor before saving.')
      return
    }
    setSaving(true)
    setError('')
    const changed = Object.fromEntries(Object.entries(fields).filter(([key, value]) => value !== original[key as keyof typeof original]))
    try {
      const response = await fetch(`/api/admin/bookings/${booking.id}/details`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          revision, ...changed,
          ...(canChooseConfirmationInvoice && invoiceRequested !== Boolean(booking.invoice_on_confirmation) ? { invoice_on_confirmation: invoiceRequested } : {}),
          ...(JSON.stringify(trip) === JSON.stringify(initialTrip) ? {} : { trip_details: trip }),
          ...(changePrice ? { daily_rate: Math.round(Number(rate) * 100), total_cost: Math.round(Number(total) * 100) } : {}),
        }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Booking details could not be saved')
      setWarnings(result.warnings)
      setOpen(false)
      router.refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Booking details could not be saved')
    } finally {
      setSaving(false)
    }
  }

  function field(key: keyof typeof fields, label: string, type = 'text', required = false) {
    return <label className="text-sm font-medium">{label}
      <input className={fieldClass} type={type} required={required} value={fields[key]} maxLength={191}
        onChange={event => setFields({ ...fields, [key]: event.target.value })} />
    </label>
  }

  const days = Math.round((Date.parse(fields.end_date) - Date.parse(fields.start_date)) / 86_400_000) + 1
  return (
    <section className="rounded-xl border border-border bg-white p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold">Edit booking</h2>
        {!open && <button type="button" onClick={startEdit} className="rounded-md border border-border px-3 py-2 text-sm font-semibold">Edit details</button>}
      </div>
      {warnings.length > 0 && <ul role="status" className="mt-3 list-disc space-y-1 pl-5 text-sm text-amber-800">
        {warnings.map(warning => <li key={warning}>{warning}</li>)}
      </ul>}
      {open && <form onSubmit={save} className="mt-4 space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          {(!booking.service_type || booking.service_type === 'vehicle') && <label className="text-sm font-medium sm:col-span-2">Vehicle
            <select disabled={!vehicleChoicesAvailable} value={fields.vehicle_id} onChange={event => setFields({ ...fields, vehicle_id: event.target.value })} className={fieldClass}>
              <option value="">Unassigned</option>
              {!vehicleChoicesAvailable && booking.vehicle_id && <option value={booking.vehicle_id}>Current vehicle</option>}
              {vehicles.map(vehicle => <option key={vehicle.id} value={vehicle.id}>{vehicle.name}</option>)}
            </select>
            {!vehicleChoicesAvailable && <span className="mt-1 block text-amber-800">Vehicle choices are unavailable. Reload to try again.</span>}
          </label>}
          {field('start_date', 'Start date', 'date', true)}
          {field('end_date', 'End date', 'date', true)}
          {field('contact_name', 'Customer name')}
          {field('contact_email', 'Customer email', 'email')}
          {field('contact_phone', 'Customer phone', 'tel')}
          {booking.hire_type === 'dry-hire' && field('driver_name', 'Named hirer / driver')}
        </div>
        {'notes' in trip && <label className="block text-sm font-medium">Trip notes
          <textarea className={fieldClass} rows={3} value={trip.notes} onChange={event => setTrip({ notes: event.target.value })} />
        </label>}
        {'pickup' in trip && <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm font-medium">Pickup address<input className={fieldClass} value={trip.pickup} onChange={event => setTrip({ ...trip, pickup: event.target.value })} /></label>
          <label className="text-sm font-medium">Destination<input className={fieldClass} value={trip.destination} onChange={event => setTrip({ ...trip, destination: event.target.value })} /></label>
        </div>}
        {'legs' in trip && trip.legs && <fieldset className="space-y-3">
          <legend className="text-sm font-semibold">Trip schedule</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm font-medium">Trip purpose<input className={fieldClass} value={trip.tripPurpose} onChange={event => setTrip({ ...trip, tripPurpose: event.target.value })} /></label>
            <label className="text-sm font-medium">Passenger count<input className={fieldClass} type="number" min="0" value={trip.passengerCount} onChange={event => setTrip({ ...trip, passengerCount: event.target.value })} /></label>
          </div>
          {trip.legs.map((leg, index) => <fieldset key={index} className="grid gap-3 rounded-md border border-border p-3 sm:grid-cols-2">
            <legend className="px-1 text-sm">Leg {index + 1}</legend>
            {([
              ['date', 'Date', 'date'], ['pickup', 'Pickup', 'text'], ['dropoff', 'Drop-off', 'text'],
              ['pickupTime', 'Pickup time', 'time'], ['dropoffTime', 'Drop-off time', 'time'],
            ] as const).map(([key, label, type]) => <label key={key} className="text-sm font-medium">{label}
              <input className={fieldClass} value={leg[key]} type={type} onChange={event => setTrip({
                ...trip, legs: trip.legs.map((item, i) => i === index ? { ...item, [key]: event.target.value } : item),
              })} />
            </label>)}
            <button type="button" className="justify-self-start text-sm text-red-700" onClick={() => setTrip({ ...trip, legs: trip.legs.filter((_, i) => i !== index) })}>Remove leg</button>
          </fieldset>)}
          <button type="button" className="rounded-md border border-border px-3 py-2 text-sm" onClick={() => setTrip({ ...trip, legs: [...trip.legs, { ...emptyTripLeg }] })} disabled={trip.legs.length >= 100}>Add trip leg</button>
        </fieldset>}
        {canChooseConfirmationInvoice && <label className="flex items-start gap-2 text-sm">
          <input className="mt-0.5" type="checkbox" checked={invoiceRequested} onChange={event => setInvoiceRequested(event.target.checked)} />
          Invoice on booking confirmation
        </label>}
        <fieldset className="space-y-2 border-t border-border pt-3">
          <legend className="text-sm font-semibold">Pricing</legend>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={changePrice} onChange={event => setChangePrice(event.target.checked)} /> Change the booked price</label>
          <p className="text-sm text-ink-3">Current total {formatCurrencyCents(booking.total_cost, /^[A-Z]{3}$/.test(booking.currency) ? booking.currency : 'AUD')}{hasInvoice && '. Review the linked invoice separately if billing needs to change.'}</p>
          {changePrice && <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm font-medium">Daily rate<input className={fieldClass} type="number" min="0" step="0.01" required value={rate} onChange={event => setRate(event.target.value)} /></label>
            <label className="text-sm font-medium">New total<input className={fieldClass} type="number" min="0" step="0.01" required value={total} onChange={event => setTotal(event.target.value)} /></label>
            <button type="button" className="justify-self-start text-sm text-accent" disabled={!(days > 0)} onClick={() => setTotal((Math.round(Number(rate) * 100) * days / 100).toFixed(2))}>Calculate total for {days > 0 ? `${days} day${days === 1 ? '' : 's'}` : 'these dates'}</button>
          </div>}
        </fieldset>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex gap-3">
          <button type="submit" disabled={saving} className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : 'Save booking'}</button>
          <button type="button" disabled={saving} onClick={() => setOpen(false)} className="rounded-md border border-border px-4 py-2 text-sm">Cancel</button>
        </div>
      </form>}
    </section>
  )
}
