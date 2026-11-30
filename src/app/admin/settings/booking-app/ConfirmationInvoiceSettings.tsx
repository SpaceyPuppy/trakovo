'use client'

import { useState, type FormEvent } from 'react'
import { CONFIRMATION_INVOICE_SETTING, type ConfirmationInvoiceMode } from '@/lib/billing/confirmation-invoice-settings'

export default function ConfirmationInvoiceSettings({ initial }: { initial: ConfirmationInvoiceMode }) {
  const [selected, setSelected] = useState(initial)
  const [saved, setSaved] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ error: boolean; message: string } | null>(null)

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setFeedback(null)
    try {
      const response = await fetch('/api/admin/settings', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [CONFIRMATION_INVOICE_SETTING]: selected }),
      })
      if (!response.ok) throw new Error((await response.json()).error ?? 'Could not save the invoice setting')
      setSaved(selected)
      setFeedback({ error: false, message: 'Invoice setting saved.' })
    } catch (error) {
      setFeedback({ error: true, message: error instanceof Error ? error.message : 'Could not save the invoice setting' })
    } finally { setBusy(false) }
  }

  return <form onSubmit={save} className="space-y-3">
    <label className="block text-sm font-semibold">When an opted-in direct hire is confirmed
      <select value={selected} disabled={busy} onChange={event => {
        setSelected(event.target.value as ConfirmationInvoiceMode)
        setFeedback(null)
      }} className="mt-1 block w-full rounded-md border border-border bg-white px-3 py-2 text-sm">
        <option value="review">Review before sending</option>
        <option value="automatic">Automatically send</option>
      </select>
    </label>
    <p className="text-sm text-ink-3">{selected === 'review'
      ? 'Create a draft. Staff can open the PDF, review the email and choose Issue & send.'
      : 'Create, issue and email the invoice through Microsoft 365. Existing review drafts still need staff approval.'}</p>
    <button type="submit" disabled={busy || selected === saved} className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{busy ? 'Saving…' : 'Save invoice setting'}</button>
    {feedback && <p role={feedback.error ? 'alert' : 'status'} className={`text-sm ${feedback.error ? 'text-red-700' : 'text-success'}`}>{feedback.message}</p>}
  </form>
}
