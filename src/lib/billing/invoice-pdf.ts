import sharp from 'sharp'
import type { InvoiceTemplates } from './invoice-template'

export interface InvoicePdfData {
  number: string
  currency: string
  issueDate: string
  dueDate: string
  draft: boolean
  void: boolean
  taxable: boolean
  issuer: string[]
  recipient: string[]
  lines: { label: string; dates: string; unit: string; tax: string; total: string }[]
  totals: [string, string][]
  notes: string
  paymentInstructions: string
  footer: string
}

const width = 595
const height = 842
const left = 43
const right = 552
const printableWidth = right - left
const bottom = 782
const renderScale = 3

function xml(value: string): string {
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char]!)
}

function wrap(value: string, available: number, size: number): string[] {
  const rows: string[] = []
  for (const paragraph of value.replace(/\r\n?/g, '\n').split('\n')) {
    let line = ''
    let used = 0
    for (const word of paragraph.trim().split(/\s+/)) {
      const chars = Array.from(word)
      const measure = (char: string) => (/[\u0020-\u024f]/u.test(char) ? /[MW@%]/.test(char) ? 0.97 : /[ilI.,' ]/.test(char) ? 0.34 : 0.68 : 1.12) * size
      const wordWidth = chars.reduce((sum, char) => sum + measure(char), 0)
      if (line && used + measure(' ') + wordWidth > available) {
        rows.push(line)
        line = ''
        used = 0
      }
      if (line) { line += ' '; used += measure(' ') }
      for (const char of chars) {
        const unit = measure(char)
        if (line && used + unit > available) { rows.push(line); line = ''; used = 0 }
        line += char
        used += unit
      }
    }
    rows.push(line)
  }
  return rows
}

// Each A4 page is rendered by the application's existing image renderer. The PDF
// container embeds those pages without introducing a browser or another dependency.
function assemblePdf(images: Buffer[]): Buffer {
  const stream = (data: Buffer, attributes = '') => Buffer.concat([
    Buffer.from(`<< /Length ${data.length} ${attributes} >>\nstream\n`), data, Buffer.from('\nendstream'),
  ])
  const pageIds = images.map((_, index) => index * 3 + 3)
  const objects = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from(`<< /Type /Pages /Count ${images.length} /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] >>`),
  ]
  for (const [index, image] of images.entries()) {
    const pageId = pageIds[index]
    objects.push(
      Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /PageImage ${pageId + 1} 0 R >> >> /Contents ${pageId + 2} 0 R >>`),
      stream(image, `/Type /XObject /Subtype /Image /Width ${width * renderScale} /Height ${height * renderScale} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`),
      stream(Buffer.from(`q ${width} 0 0 ${height} 0 0 cm /PageImage Do Q`)),
    )
  }
  const chunks = [Buffer.from('%PDF-1.4\n%\xff\xff\xff\xff\n', 'latin1')]
  const offsets: number[] = []
  let offset = chunks[0].length
  for (const [index, object] of objects.entries()) {
    offsets.push(offset)
    const chunk = Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), object, Buffer.from('\nendobj\n')])
    chunks.push(chunk)
    offset += chunk.length
  }
  chunks.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(value => `${String(value).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`))
  return Buffer.concat(chunks)
}

export async function renderInvoicePdf(data: InvoicePdfData, layout: InvoiceTemplates['pdf'], logo?: Buffer): Promise<Buffer> {
  const pages: string[][] = [[]]
  let y = 0
  const draw = (value: string) => pages[pages.length - 1].push(value)
  const text = (value: string, x: number, baseline: number, size = 11, options: { bold?: boolean; right?: boolean; colour?: string } = {}) => {
    draw(`<text x="${x}" y="${baseline}" font-size="${size}" font-weight="${options.bold ? 700 : 400}" text-anchor="${options.right ? 'end' : 'start'}" fill="${options.colour ?? '#17232b'}">${xml(value)}</text>`)
  }
  const rule = (baseline: number) => draw(`<path d="M${left} ${baseline}H${right}" stroke="#dbe1e6" />`)
  const heading = data.draft ? 'Draft invoice' : data.void ? 'Void invoice' : data.taxable ? 'Tax invoice' : 'Invoice'
  function header(first: boolean) {
    draw(`<rect x="${left}" y="35" width="${printableWidth}" height="4" fill="${layout.accent}" />`)
    if (first && logo) draw(`<image x="${left}" y="49" width="145" height="48" href="data:image/png;base64,${logo.toString('base64')}" />`)
    text(heading, right, 68, 25, { bold: true, right: true, colour: layout.accent })
    text(data.number, right, 88, 12, { bold: true, right: true })
    y = first ? 132 : 112
  }
  function ensure(required: number, repeat?: () => void) {
    if (y + required <= bottom) return
    pages.push([])
    header(false)
    repeat?.()
  }
  function paragraph(label: string, value: string) {
    if (!value) return
    const lines = wrap(value, printableWidth, 10)
    ensure(40)
    y += 10
    text(label, left, y, 10, { bold: true, colour: layout.accent })
    y += 15
    for (const line of lines) { ensure(15); text(line, left, y, 10); y += 14 }
    y += 8
  }

  header(true)
  text(`Issued: ${data.issueDate || '—'} · Due: ${data.dueDate || '—'} · ${data.currency}`, right, 106, 10, { right: true })
  text('FROM', left, y, 10, { bold: true, colour: layout.accent })
  const recipientX = 307
  text('BILL TO', recipientX, y, 10, { bold: true, colour: layout.accent })
  y += 20
  const issuerLines = data.issuer.flatMap(value => wrap(value, 220, 11))
  const recipientLines = data.recipient.flatMap(value => wrap(value, 235, 11))
  for (let index = 0; index < Math.max(issuerLines.length, recipientLines.length); index++) {
    ensure(15)
    if (issuerLines[index]) text(issuerLines[index], left, y, 11, { bold: index === 0 })
    if (recipientLines[index]) text(recipientLines[index], recipientX, y, 11, { bold: index === 0 })
    y += 15
  }
  y += 18

  const columns = [
    ...(layout.serviceDates ? [{ key: 'dates', label: 'Service dates', width: 107 }] as const : []),
    ...(layout.unitPrice ? [{ key: 'unit', label: 'Unit price', width: 79 }] as const : []),
    ...(layout.taxColumn && data.taxable ? [{ key: 'tax', label: 'GST', width: 75 }] as const : []),
    { key: 'total', label: 'Amount', width: 92 } as const,
  ]
  const descriptionWidth = printableWidth - columns.reduce((sum, column) => sum + column.width, 0)
  function columnHeader() {
    draw(`<rect x="${left}" y="${y}" width="${printableWidth}" height="26" fill="#eef2f5" />`)
    text('Description', left + 8, y + 17, 10, { bold: true })
    let x = left + descriptionWidth
    for (const column of columns) { x += column.width; text(column.label, x - 8, y + 17, 10, { bold: true, right: true }) }
    y += 37
  }
  ensure(53)
  columnHeader()
  for (const line of data.lines) {
    const descriptions = wrap(line.label, descriptionWidth - 16, 10)
    const values = columns.map(column => wrap(line[column.key], column.width - 16, 10))
    const rows = Math.max(descriptions.length, ...values.map(value => value.length))
    ensure(Math.min(rows * 14 + 12, 100), columnHeader)
    for (let index = 0; index < rows; index++) {
      ensure(14, columnHeader)
      if (descriptions[index]) text(descriptions[index], left + 8, y, 10)
      let x = left + descriptionWidth
      for (const [columnIndex, column] of columns.entries()) {
        x += column.width
        if (values[columnIndex][index]) text(values[columnIndex][index], x - 8, y, 10, { right: true, bold: column.key === 'total' })
      }
      y += 14
    }
    rule(y - 5)
    y += 6
  }
  ensure(data.totals.length * 19 + 22)
  y += 15
  for (const [index, [label, value]] of data.totals.entries()) {
    const bold = index === data.totals.length - 1
    text(label, right - 112, y, 11, { right: true, bold })
    text(value, right - 8, y, 11, { right: true, bold })
    y += 19
  }
  paragraph('Notes', data.notes)
  paragraph('Payment instructions', data.paymentInstructions)
  paragraph('Additional information', data.footer)

  const images: Buffer[] = []
  for (const [index, page] of pages.entries()) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width * renderScale}" height="${height * renderScale}" viewBox="0 0 ${width} ${height}">
      <rect width="100%" height="100%" fill="white" />
      <g font-family="Arial, Liberation Sans, sans-serif">${page.join('')}
      <text x="${right}" y="812" font-size="9" text-anchor="end" fill="#52616a">${xml(data.number)} · ${index + 1} / ${pages.length}</text></g>
    </svg>`
    images.push(await sharp(Buffer.from(svg)).flatten({ background: '#ffffff' }).toColourspace('srgb').jpeg({ quality: 84 }).toBuffer())
  }
  return assemblePdf(images)
}
