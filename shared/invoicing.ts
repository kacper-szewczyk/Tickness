// Invoices from billable hours (the invoicing feature), shared by the web app and Cloud Functions. Pure: no Firebase,
// no i18n, no network. functions/src/invoicing holds the connectors to invoicing tools and the Firestore side.
//
// An invoice line groups a client's billable entries by project, by project and task, or into one line, and also by
// hourly rate, so every line has one net unit price and its quantity is hours. Quantities are kept in hundredths of an
// hour, the precision an invoice shows, and a line's net total is quantity × unit price, which is what the invoicing
// tool computes too.

/** The documents Tickness creates: an issued VAT invoice, or a proforma the user converts in the invoicing tool. */
export type InvoiceKind = 'vat' | 'proforma'
export const INVOICE_KINDS: readonly InvoiceKind[] = ['vat', 'proforma']

/** How billable entries become invoice lines. */
export type LineGrouping = 'project' | 'projectTask' | 'single'
export const LINE_GROUPINGS: readonly LineGrouping[] = ['project', 'projectTask', 'single']

/**
 * The VAT rates an invoice line can have: percentages, `zw` (exempt) and `np` (not subject, e.g. reverse charge). Each
 * connector lists the ones its tool accepts and maps them to the tool's own codes.
 */
export const INVOICE_TAX_RATES = ['23', '8', '5', '0', 'zw', 'np'] as const
export type InvoiceTaxRate = (typeof INVOICE_TAX_RATES)[number]
export const DEFAULT_TAX_RATE: InvoiceTaxRate = '23'

export function isInvoiceTaxRate(value: unknown): value is InvoiceTaxRate {
  return typeof value === 'string' && (INVOICE_TAX_RATES as readonly string[]).includes(value)
}

/** The most entries one invoice may cover; a longer range has to be split. */
export const MAX_INVOICE_ENTRIES = 2000

/** Line names are capped to what invoicing tools show comfortably on a line. */
export const MAX_LINE_NAME_LENGTH = 200

/** A completed billable entry with its stored rate, ready to be put on an invoice line. */
export type InvoiceableEntry = {
  id: string
  projectId: string | null
  projectName: string
  taskId: string | null
  taskName: string
  durationSeconds: number
  hourlyRateMinor: number
}

/** One invoice line. `durationSeconds` is the exact sum; `quantityHundredths` is the rounded quantity in hours × 100. */
export type InvoiceLine = {
  key: string
  name: string
  durationSeconds: number
  quantityHundredths: number
  priceNetMinor: number
  totalNetMinor: number
  entryIds: string[]
}

/** Seconds as hundredths of an hour, rounded half up: 1 h 20 min → 133 (1.33 h). */
export function hoursHundredths(seconds: number): number {
  return Math.round(seconds / 36)
}

/** A line's net total in minor units: quantity × unit price, rounded half away from zero. */
export function lineTotalMinor(quantityHundredths: number, priceNetMinor: number): number {
  const total = (Math.abs(quantityHundredths) * priceNetMinor) / 100
  return Math.sign(quantityHundredths) * Math.round(total)
}

/**
 * A line's gross total in minor units: the net total plus its VAT, rounded half away from zero. Exempt (zw) and
 * not-subject (np) lines carry no VAT. Dividing the result by 1 + rate always rounds back to the same net total.
 */
export function lineGrossMinor(totalNetMinor: number, tax: InvoiceTaxRate): number {
  const percent = tax === 'zw' || tax === 'np' ? 0 : Number(tax)
  const vat = Math.sign(totalNetMinor) * Math.round((Math.abs(totalNetMinor) * percent) / 100)
  return totalNetMinor + vat
}

/** Hundredths of an hour as a decimal quantity: 133 → "1.33". */
export function quantityText(quantityHundredths: number): string {
  const sign = quantityHundredths < 0 ? '-' : ''
  const value = Math.abs(quantityHundredths)
  return `${sign}${Math.floor(value / 100)}.${String(value % 100).padStart(2, '0')}`
}

/** Minor units as a decimal amount: 15050 → "150.50". */
export function minorText(minor: number): string {
  return quantityText(minor)
}

/**
 * The line an entry belongs to under a grouping. The rate is part of the key, so an entry whose rate changes after
 * invoicing no longer belongs to its line.
 */
export function lineKey(
  entry: Pick<InvoiceableEntry, 'projectId' | 'taskId' | 'hourlyRateMinor'>,
  grouping: LineGrouping,
): string {
  const project = entry.projectId ?? '-'
  const group =
    grouping === 'single' ? 'all' : grouping === 'project' ? `p:${project}` : `p:${project}/t:${entry.taskId ?? '-'}`
  return `${group}|r:${entry.hourlyRateMinor}`
}

export type LineNames = {
  /** The name of the single line, typed by the owner. */
  single: string
  /** Used for entries without a project. */
  noProject: string
}

function lineName(entry: InvoiceableEntry, grouping: LineGrouping, names: LineNames): string {
  if (grouping === 'single') return names.single
  const project = entry.projectId ? entry.projectName.trim() || names.noProject : names.noProject
  if (grouping === 'project' || !entry.taskId || !entry.taskName.trim()) return project
  return `${project} – ${entry.taskName.trim()}`
}

/** Groups entries into lines, sorted by name and then by unit price, so the preview and the invoice match. */
export function buildInvoiceLines(
  entries: readonly InvoiceableEntry[],
  grouping: LineGrouping,
  names: LineNames,
): InvoiceLine[] {
  const lines = new Map<string, InvoiceLine>()
  for (const entry of entries) {
    const key = lineKey(entry, grouping)
    let line = lines.get(key)
    if (!line) {
      line = {
        key,
        name: lineName(entry, grouping, names).slice(0, MAX_LINE_NAME_LENGTH),
        durationSeconds: 0,
        quantityHundredths: 0,
        priceNetMinor: entry.hourlyRateMinor,
        totalNetMinor: 0,
        entryIds: [],
      }
      lines.set(key, line)
    }
    line.durationSeconds += entry.durationSeconds
    line.entryIds.push(entry.id)
  }
  return [...lines.values()]
    .map((line) => {
      const quantityHundredths = hoursHundredths(line.durationSeconds)
      return { ...line, quantityHundredths, totalNetMinor: lineTotalMinor(quantityHundredths, line.priceNetMinor) }
    })
    .filter((line) => line.quantityHundredths > 0)
    .sort((a, b) => a.name.localeCompare(b.name) || a.priceNetMinor - b.priceNetMinor || a.key.localeCompare(b.key))
}

/** The net total of lines in minor units. */
export function invoiceTotalMinor(lines: readonly Pick<InvoiceLine, 'totalNetMinor'>[]): number {
  return lines.reduce((total, line) => total + line.totalNetMinor, 0)
}

/** What the change tracking saw last for an invoiced entry. */
export type InvoicedEntryState = {
  /** Whether the entry still belongs to its invoice line: same client, line and rate, still billable, not deleted. */
  belongs: boolean
  durationSeconds: number
}

/** `ok`: as invoiced; `changed`: edited after invoicing; `ignored`: the owner kept the invoice as it is. */
export type InvoicedEntryStatus = 'pending' | 'ok' | 'changed' | 'ignored'

/** The status of an invoiced entry after a change, given what it was invoiced for and any ignored change. */
export function invoicedEntryStatus(
  billedSeconds: number,
  current: InvoicedEntryState,
  ignored: InvoicedEntryState | null,
): Exclude<InvoicedEntryStatus, 'pending'> {
  if (current.belongs && current.durationSeconds === billedSeconds) return 'ok'
  if (ignored && ignored.belongs === current.belongs && ignored.durationSeconds === current.durationSeconds) {
    return 'ignored'
  }
  return 'changed'
}

/** The legal basis of a VAT exemption the owner types, for a tool that takes it as text. */
export const MAX_EXEMPTION_TEXT_LENGTH = 200

/** Invoice numbers the owner types are capped to what invoicing tools accept. */
export const MAX_INVOICE_NUMBER_LENGTH = 40

/** A number the owner typed for an invoice: one line of printable text, trimmed. */
export function isInvoiceNumber(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value === value.trim() &&
    value.length > 0 &&
    value.length <= MAX_INVOICE_NUMBER_LENGTH &&
    // oxlint-disable-next-line no-control-regex -- rejecting control characters is the point
    !/[\u0000-\u001f\u007f]/.test(value)
  )
}

/**
 * The groups of digits in an invoice number issued on `issueDay`, and which of them are its year, its month and its
 * counter: the first group that is not the year or month of `issueDay`. Null when there is no counter.
 */
function numberParts(
  number: string,
  issueDay: string,
): { groups: { start: number; text: string }[]; yearIndex: number; monthIndex: number; counterIndex: number } | null {
  const groups = [...number.matchAll(/\d+/g)].map((match) => ({ start: match.index, text: match[0] }))
  if (groups.length === 0) return null
  const [year, month] = issueDay.split('-').map(Number)
  const yearIndex = groups.findIndex((group) => group.text.length === 4 && Number(group.text) === year)
  let monthIndex = -1
  if (yearIndex !== -1) {
    const months = groups
      .map((group, index) => ({ group, index }))
      .filter(({ group, index }) => index !== yearIndex && group.text.length <= 2 && Number(group.text) === month)
    monthIndex = (months.find(({ index }) => Math.abs(index - yearIndex) === 1) ?? months[0])?.index ?? -1
  }
  const counterIndex = groups.findIndex((_, index) => index !== yearIndex && index !== monthIndex)
  return counterIndex === -1 ? null : { groups, yearIndex, monthIndex, counterIndex }
}

/**
 * The counter of an invoice number issued on `issueDay`, for a tool that takes only the counter and builds the rest
 * of the number from its own series: `FV 13/12/2026` issued in December 2026 → 13. Null when there is none.
 */
export function invoiceCounter(number: string, issueDay: string): number | null {
  const parts = numberParts(number, issueDay)
  if (!parts) return null
  const counter = Number(parts.groups[parts.counterIndex].text)
  return Number.isSafeInteger(counter) && counter > 0 ? counter : null
}

/**
 * A best guess at the number after `last`, the last invoice number of a series, so a new invoicing tool continues it.
 * The counter is the first group of digits that is not the year or month of `lastIssueDay`. When the number holds its
 * year (and month), a new year (or month) on `issueDay` restarts the counter at 1: `FV 12/11/2026` issued in November
 * is followed by `FV 1/12/2026` in December, and `FV 12/12/2026` by `FV 13/12/2026`. Leading zeros are kept. Returns
 * null when there is no counter to find; the owner types the number then.
 */
export function nextInvoiceNumber(last: string, lastIssueDay: string, issueDay: string): string | null {
  const parts = numberParts(last, lastIssueDay)
  if (!parts) return null
  const { groups, yearIndex, monthIndex, counterIndex } = parts
  const [lastYear, lastMonth] = lastIssueDay.split('-').map(Number)
  const [year, month] = issueDay.split('-').map(Number)

  const restart = yearIndex !== -1 && (year !== lastYear || (monthIndex !== -1 && month !== lastMonth))
  const padded = (value: number, width: number) => String(value).padStart(width, '0')
  const replacements = new Map<number, string>()
  const counter = groups[counterIndex].text
  // A counter is padded only if it was written with leading zeros, like 0042; a month always keeps its width.
  const counterWidth = counter.startsWith('0') ? counter.length : 1
  replacements.set(counterIndex, padded(restart ? 1 : Number(counter) + 1, counterWidth))
  if (restart) {
    replacements.set(yearIndex, String(year))
    if (monthIndex !== -1) replacements.set(monthIndex, padded(month, groups[monthIndex].text.length))
  }
  let result = ''
  let position = 0
  groups.forEach((group, index) => {
    result += last.slice(position, group.start) + (replacements.get(index) ?? group.text)
    position = group.start + group.text.length
  })
  return result + last.slice(position)
}
