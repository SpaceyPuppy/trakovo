'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { fillInvoiceTemplate, invoiceFields, sampleInvoiceFields, type InvoiceTemplates } from '@/lib/billing/invoice-template'

const input = 'mt-1 block w-full rounded-md border border-border px-3 py-2 text-sm'
const toggles = [
  ['logo', 'Show site logo'], ['issuerContact', 'Show business email and phone'],
  ['serviceDates', 'Service dates column'], ['unitPrice', 'Unit price column'], ['taxColumn', 'GST column for taxable invoices'],
] as const

export default function InvoiceTemplatesForm({ initial }: { initial: InvoiceTemplates }) {
  const [values, setValues] = useState(initial)
  const [tab, setTab] = useState<'pdf' | 'email' | null>(null)
  const [pdfPreview, setPdfPreview] = useState<string | null>(null)
  const [busy, setBusy] = useState<'preview' | 'save' | null>(null)
  const [feedback, setFeedback] = useState<{ error: boolean; message: string } | null>(null)
  useEffect(() => () => { if (pdfPreview) URL.revokeObjectURL(pdfPreview) }, [pdfPreview])

  function setPdf<K extends keyof InvoiceTemplates['pdf']>(key: K, value: InvoiceTemplates['pdf'][K]) {
    setValues(current => ({ ...current, pdf: { ...current.pdf, [key]: value } }))
    setPdfPreview(null)
    setFeedback(null)
  }

  async function submit(action: 'preview' | 'save') {
    setBusy(action)
    setFeedback(null)
    try {
      const response = await fetch('/api/admin/settings/invoice-templates', {
        method: action === 'save' ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values),
      })
      if (!response.ok) throw new Error((await response.json()).error ?? 'Invoice templates could not be updated')
      if (action === 'preview') setPdfPreview(URL.createObjectURL(await response.blob()))
      else setFeedback({ error: false, message: 'Invoice templates saved.' })
    } catch (error) {
      setFeedback({ error: true, message: error instanceof Error ? error.message : 'Invoice templates could not be updated' })
    } finally {
      setBusy(null)
    }
  }

  return <section className="rounded-xl border border-border bg-white p-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-sm font-semibold">Invoice templates</h2>
      <div className="flex gap-2">
        {(['pdf', 'email'] as const).map(item => <button type="button" key={item} aria-expanded={tab === item}
          className={`rounded-md border px-3 py-2 text-sm font-semibold ${tab === item ? 'border-accent text-accent' : 'border-border text-ink-3'}`}
          onClick={() => { setTab(tab === item ? null : item); setFeedback(null) }}>{item === 'pdf' ? 'Invoice PDF' : 'Invoice email'}</button>)}
      </div>
    </div>
    {tab && <div className="mt-4 space-y-4 border-t border-border pt-4">
      <fieldset disabled={Boolean(busy)} className="space-y-4">
        <p className="text-sm text-ink-3">Template variables {invoiceFields.map(field => <code key={field} className="mr-2 inline-block text-xs text-accent">{`{{${field}}}`}</code>)}</p>
        {tab === 'pdf' ? <>
          <div className="grid gap-3 text-sm sm:grid-cols-2">
            <label className="flex items-center gap-2 font-medium">Accent colour <input type="color" value={values.pdf.accent} onChange={event => setPdf('accent', event.target.value)} /></label>
            {toggles.map(([key, label]) => <label key={key} className="flex items-center gap-2"><input type="checkbox" checked={values.pdf[key]} onChange={event => setPdf(key, event.target.checked)} />{label}</label>)}
          </div>
          <p className="text-sm text-ink-3">Manage issuer details in Billing &amp; Invoices and the logo in General settings. <Link className="text-accent underline" href="/admin/invoices">Billing &amp; Invoices</Link> · <Link className="text-accent underline" href="/admin/settings">General settings</Link></p>
          <label className="block text-sm font-medium">Payment instructions<textarea rows={4} maxLength={5000} className={input} value={values.pdf.paymentInstructions} onChange={event => setPdf('paymentInstructions', event.target.value)} /></label>
          <label className="block text-sm font-medium">Footer<textarea rows={3} maxLength={5000} className={input} value={values.pdf.footer} onChange={event => setPdf('footer', event.target.value)} /></label>
        </> : <>
          <label className="block text-sm font-medium">Subject<input maxLength={250} className={input} value={values.email.subject}
            onChange={event => setValues({ ...values, email: { ...values.email, subject: event.target.value } })} /></label>
          <label className="block text-sm font-medium">Message<textarea rows={8} maxLength={5000} className={input} value={values.email.body}
            onChange={event => setValues({ ...values, email: { ...values.email, body: event.target.value } })} /></label>
          <div className="rounded-md border border-border bg-bg p-4 text-sm">
            <h3 className="mb-2 font-semibold">Sample email</h3>
            <p className="font-medium">{fillInvoiceTemplate(values.email.subject, sampleInvoiceFields)}</p>
            <p className="mt-2 whitespace-pre-wrap break-words text-ink-3">{fillInvoiceTemplate(values.email.body, sampleInvoiceFields)}</p>
          </div>
        </>}
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" disabled={Boolean(busy)} onClick={() => submit('save')} className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{busy === 'save' ? 'Saving…' : 'Save invoice templates'}</button>
        {tab === 'pdf' && <button type="button" disabled={Boolean(busy)} onClick={() => submit('preview')} className="rounded-md border border-border px-4 py-2 text-sm disabled:opacity-50">{busy === 'preview' ? 'Generating…' : 'Preview sample PDF'}</button>}
      </div>
      {feedback && <p role={feedback.error ? 'alert' : 'status'} className={`text-sm ${feedback.error ? 'text-red-700' : 'text-success'}`}>{feedback.message}</p>}
      {tab === 'pdf' && pdfPreview && <div className="space-y-2">
        <a href={pdfPreview} target="_blank" rel="noreferrer" className="text-sm font-medium text-accent underline">Open sample PDF</a>
        <iframe title="Sample invoice PDF" src={pdfPreview} className="h-[520px] w-full rounded-md border border-border" />
      </div>}
    </div>}
  </section>
}
