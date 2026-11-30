'use client'

import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import type { InvoiceDelivery } from '@/lib/billing/invoice-delivery'

type Email = { recipient: string; subject: string; message: string }
const statusLabel: Record<InvoiceDelivery['status'], string> = {
  sending: 'Sending', accepted: 'Accepted by Microsoft 365', failed: 'Rejected', unknown: 'Outcome needs review',
}
const input = 'mt-1 block w-full rounded-md border border-border px-3 py-2 text-sm'

export default function SendInvoice({ invoiceId, initialHistory, draftReview }: { invoiceId: string; initialHistory: InvoiceDelivery[]; draftReview: boolean }) {
  const router = useRouter()
  const url = `/api/admin/invoices/${invoiceId}`
  const [email, setEmail] = useState<Email | null>(null)
  const [draft, setDraft] = useState(draftReview)
  const [history, setHistory] = useState(initialHistory)
  const [busy, setBusy] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [feedback, setFeedback] = useState<{ error: boolean; message: string } | null>(null)
  const last = history[0]
  const isResend = last?.status === 'accepted' || last?.status === 'unknown'

  async function load() {
    const response = await fetch(`${url}/send`, { cache: 'no-store' })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error ?? 'Could not load the invoice email')
    return result as { email: Email; history: InvoiceDelivery[]; draft: boolean }
  }

  async function open() {
    setBusy(true)
    setFeedback(null)
    try {
      const result = await load()
      setEmail(result.email)
      setDraft(result.draft)
      setHistory(result.history)
      setConfirmed(false)
    } catch (error) {
      setFeedback({ error: true, message: error instanceof Error ? error.message : 'Could not load the invoice email' })
    } finally {
      setBusy(false)
    }
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!email || busy) return
    setBusy(true)
    setFeedback(null)
    try {
      const response = await fetch(`${url}/send`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...email, recipient: email.recipient.trim(), last_attempt_id: last?.id ?? null, acknowledge_previous: confirmed, issue_draft: draft }),
      })
      if (!response.ok) {
        const result = await response.json()
        setFeedback({ error: true, message: result.error ?? 'Could not send the invoice' })
      } else {
        setFeedback({ error: false, message: 'Microsoft 365 accepted the invoice email.' })
        setEmail(null)
      }
      const result = await load()
      setDraft(result.draft)
      setHistory(result.history)
      if (draft !== result.draft) router.refresh()
    } catch {
      setFeedback({ error: true, message: 'The email or its status could not be verified. Reopen the email to check send history and Microsoft Sent Items before retrying.' })
      setEmail(null)
    } finally {
      setConfirmed(false)
      setBusy(false)
    }
  }

  return <section className="mb-5 max-w-[900px] rounded-xl border border-border bg-white p-5 print:hidden">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 className="font-semibold">Invoice email</h2>
        {last && <p className="text-sm text-ink-3">{statusLabel[last.status]}</p>}
        {draft && <p className="text-sm text-ink-3">Review the draft PDF and email before issuing and sending.</p>}
      </div>
      {!email && <button type="button" onClick={open} disabled={busy} className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{busy ? 'Loading…' : draft ? 'Review & send' : 'Send invoice'}</button>}
    </div>
    {email && <form className="mt-4 space-y-3" onSubmit={send}>
      <fieldset disabled={busy} className="space-y-3">
        <label className="block text-sm font-medium">To<input className={input} type="email" required maxLength={254} value={email.recipient} onChange={event => setEmail({ ...email, recipient: event.target.value })} /></label>
        <label className="block text-sm font-medium">Subject<input className={input} required maxLength={512} value={email.subject} onChange={event => setEmail({ ...email, subject: event.target.value })} /></label>
        <label className="block text-sm font-medium">Message<textarea className={input} required rows={7} maxLength={20_000} value={email.message} onChange={event => setEmail({ ...email, message: event.target.value })} /></label>
        <a className="inline-block text-sm font-medium text-accent underline" href={`${url}/document`} target="_blank" rel="noreferrer">Preview PDF attachment</a>
        {isResend && <label className="flex items-start gap-2 text-sm text-amber-800">
          <input className="mt-1" type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
          {last.status === 'unknown' ? 'I checked Microsoft Sent Items and want to try sending this invoice again.' : 'I want to send another copy of this invoice.'}
        </label>}
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={busy || (isResend && !confirmed) || last?.status === 'sending'} className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{busy ? 'Sending…' : draft ? 'Issue & send' : 'Send with PDF'}</button>
        <button type="button" disabled={busy} onClick={() => setEmail(null)} className="rounded-md border border-border px-4 py-2 text-sm">Close</button>
        {last?.status === 'sending' && <button type="button" disabled={busy} onClick={open} className="px-2 text-sm text-accent underline">Check send status</button>}
      </div>
    </form>}
    {feedback && <p role={feedback.error ? 'alert' : 'status'} className={`mt-3 text-sm ${feedback.error ? 'text-red-700' : 'text-success'}`}>{feedback.message}</p>}
    {history.length > 0 && <details open={Boolean(email)} className="mt-4 border-t border-border pt-3 text-sm">
      <summary className="cursor-pointer font-medium">Send history</summary>
      <ol className="mt-2 space-y-2">
        {history.map(attempt => <li key={attempt.id} className="rounded-md bg-bg p-3">
          <div className="flex flex-wrap justify-between gap-1"><span className="font-medium">{statusLabel[attempt.status]}</span><time>{new Date(attempt.created_at).toLocaleString('en-AU')}</time></div>
          <p className="break-words text-ink-3">{attempt.recipient} · {attempt.actor}</p>
          {attempt.detail && <p className="mt-1 text-ink-3">{attempt.detail}</p>}
        </li>)}
      </ol>
    </details>}
  </section>
}
