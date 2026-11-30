import type { TripLeg } from '@/types'

export const tripLegFields = ['date', 'pickup', 'dropoff', 'pickupTime', 'dropoffTime'] as const
export const emptyTripLeg: TripLeg = { date: '', pickup: '', dropoff: '', pickupTime: '', dropoffTime: '' }

export function readTripDetails(value: string | null) {
  let parsed: unknown
  try { parsed = JSON.parse(value ?? 'null') } catch { parsed = null }
  const legacyLegs = Array.isArray(parsed)
  const data = parsed && typeof parsed === 'object' && !legacyLegs ? parsed as Record<string, unknown> : {}
  const rawLegs: unknown[] = legacyLegs ? parsed as unknown[] : Array.isArray(data.legs) ? data.legs : []
  const legs = rawLegs.map(leg => {
    const row = leg && typeof leg === 'object' ? leg as Record<string, unknown> : {}
    return Object.fromEntries(tripLegFields.map(key => [key, typeof row[key] === 'string' ? row[key] : ''])) as unknown as TripLeg
  })
  return { data, legs, legacyLegs, structured: legacyLegs || parsed !== null && typeof parsed === 'object' }
}
