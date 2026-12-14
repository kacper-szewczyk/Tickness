// Invoices in an invoicing tool (the invoicing feature). The web app reads the connection, invoices and invoiced
// entries; only the invoicing callables write them. The tools themselves are connectors in Cloud Functions, which
// describe themselves through `listInvoicingConnectors`. See functions/src/invoicing/invoices.ts.
import {
  Timestamp,
  collection,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
  type Unsubscribe,
} from 'firebase/firestore'
import type { MissingInvoiceField } from '../../shared/clientBilling'
import {
  nextInvoiceNumber,
  type InvoiceKind,
  type InvoiceLine,
  type InvoiceTaxRate,
  type LineGrouping,
} from '../../shared/invoicing'
import { i18n } from '../i18n'
import { readableError } from './errors'
import { callFunction, db } from './firebase'
import type { EntryInvoice } from './amounts'
import { reportRange, type ReportFilters } from './reportFormat'

export type { InvoiceKind, InvoiceTaxRate, LineGrouping } from '../../shared/invoicing'

/** A credential the owner types to connect; `secret` ones are typed as passwords. */
export type CredentialField = { id: string; secret: boolean; maxLength: number }

/** An invoicing tool a workspace can connect, as the Functions describe it. */
export type InvoicingConnector = {
  id: string
  name: string
  credentialFields: CredentialField[]
  kinds: InvoiceKind[]
  taxRates: InvoiceTaxRate[]
  corrections: boolean
  /** Whether the owner says if a correction fixes a mistake or has another reason (`CorrectionReasonKind`). */
  correctionReasonKinds: boolean
  /** Whether the owner can have the tool send an invoice or a correction to KSeF as soon as it creates it. */
  sendToKsef: boolean
  /** Whether an invoice at the `zw` rate needs a reason for the exemption from `listInvoicingExemptions`. */
  exemptions: boolean
  /** The currencies the tool takes a proforma in; null or missing (Functions older than this field) for any. */
  proformaCurrencies?: string[] | null
  /** The currencies of the invoices the tool takes a correction of; null or missing for any. */
  correctionCurrencies?: string[] | null
}

/** The exemption reason for a legal basis the owner types themselves, for a tool that lists it. */
export const OTHER_EXEMPTION_ID = 'other'

/** Whether the connector takes a proforma in `currency`. */
export function takesProforma(connector: Pick<InvoicingConnector, 'proformaCurrencies'>, currency: string): boolean {
  return !connector.proformaCurrencies || connector.proformaCurrencies.includes(currency)
}

/** Whether the connector takes a correction of an invoice in `currency`. */
export function takesCorrection(
  connector: Pick<InvoicingConnector, 'correctionCurrencies'>,
  currency: string,
): boolean {
  return !connector.correctionCurrencies || connector.correctionCurrencies.includes(currency)
}

/** Why an invoice is corrected: a mistake on it, such as hours recorded wrongly, or another reason. */
export type CorrectionReasonKind = 'mistake' | 'other'
export const CORRECTION_REASON_KINDS: readonly CorrectionReasonKind[] = ['mistake', 'other']

/** The owner's choices for a correction, beyond the reason in their own words. */
export type CorrectionOptions = {
  /** For a tool with `correctionReasonKinds`; null for any other. */
  reasonKind: CorrectionReasonKind | null
  /** For a tool with `sendToKsef`. */
  sendToKsef: boolean
}

/** A reason for a VAT exemption the connected tool offers. */
export type ExemptionReason = { id: string; label: string }

/** The owner's view of the connected tool: the account and the secret's last four characters, never the secret. */
export type InvoicingConnection = {
  connectorId: string
  accountLabel: string
  last4: string
  lastTaxRate: InvoiceTaxRate | null
}

/** Connections and invoices stored before there were connectors are Fakturownia's. */
const LEGACY_PROVIDER = 'fakturownia'

export type StoredInvoiceLine = Omit<InvoiceLine, 'entryIds'> & { before?: Omit<InvoiceLine, 'entryIds'> }

export type InvoiceRecord = {
  id: string
  /** The connector the invoice went to. */
  provider: string
  status: 'creating' | 'issued'
  kind: InvoiceKind | 'correction'
  number: string | null
  /** The number the owner chose, when the tool gave the invoice another one. */
  expectedNumber: string | null
  externalId: number | string | null
  /** A link that opens the invoice in its tool. */
  url: string | null
  /** Fakturownia's share token, on invoices created before `url` was stored. */
  token: string | null
  govStatus: string | null
  govId: string | null
  clientId: string
  clientName: string
  startDay: string
  endDay: string
  issueDay: string
  taxRate: InvoiceTaxRate
  currency: string
  lines: StoredInvoiceLine[]
  totalNetMinor: number
  entryCount: number
  changedCount: number
  correctsNumber: string | null
  reason: string | null
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const optionalText = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

function readLine(value: unknown): StoredInvoiceLine | null {
  if (!value || typeof value !== 'object') return null
  const data = value as Record<string, unknown>
  const line: StoredInvoiceLine = {
    key: text(data.key),
    name: text(data.name),
    durationSeconds: count(data.durationSeconds),
    quantityHundredths: count(data.quantityHundredths),
    priceNetMinor: count(data.priceNetMinor),
    totalNetMinor: count(data.totalNetMinor),
  }
  const before = readLine(data.before)
  if (before) line.before = before
  return line
}

export function readInvoice(id: string, data: Record<string, unknown>): InvoiceRecord {
  const kind = data.kind === 'proforma' || data.kind === 'correction' ? data.kind : 'vat'
  return {
    id,
    provider: optionalText(data.provider) ?? LEGACY_PROVIDER,
    status: data.status === 'issued' ? 'issued' : 'creating',
    kind,
    number: optionalText(data.number),
    expectedNumber: optionalText(data.expectedNumber),
    externalId:
      typeof data.externalId === 'number' || (typeof data.externalId === 'string' && data.externalId)
        ? data.externalId
        : null,
    url: safeUrl(data.url),
    token: optionalText(data.token),
    govStatus: optionalText(data.govStatus),
    govId: optionalText(data.govId),
    clientId: text(data.clientId),
    clientName: text(data.clientName),
    startDay: text(data.startDay),
    endDay: text(data.endDay),
    issueDay: text(data.issueDay),
    taxRate: (text(data.taxRate) || '23') as InvoiceTaxRate,
    currency: text(data.currency),
    lines: Array.isArray(data.lines) ? data.lines.flatMap((line) => readLine(line) ?? []) : [],
    totalNetMinor: count(data.totalNetMinor),
    entryCount: count(data.entryCount),
    changedCount: count(data.changedCount),
    correctsNumber: optionalText(data.correctsNumber),
    reason: optionalText(data.reason),
  }
}

/** The `integrations` document of a connected tool, read in its current shape or in Fakturownia's older one. */
export function readConnection(id: string, data: Record<string, unknown>): InvoicingConnection | null {
  const legacySubdomain = optionalText(data.subdomain)
  const accountLabel = optionalText(data.accountLabel) ?? (legacySubdomain ? `${legacySubdomain}.fakturownia.pl` : null)
  if (!accountLabel) return null
  const lastTaxRate = typeof data.lastTaxRate === 'string' ? (data.lastTaxRate as InvoiceTaxRate) : null
  return { connectorId: id, accountLabel, last4: text(data.last4) || text(data.tokenLast4), lastTaxRate }
}

/** Owners only. `null` while no tool is connected; a workspace connects at most one. */
export function subscribeToInvoicingConnection(
  workspaceId: string,
  onChange: (connection: InvoicingConnection | null) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    collection(db, 'workspaces', workspaceId, 'integrations'),
    (snapshot) => {
      const connections = snapshot.docs.flatMap((item) => readConnection(item.id, item.data()) ?? [])
      onChange(connections[0] ?? null)
    },
    onError,
  )
}

/** Owners only: the newest invoices first. */
export function subscribeToInvoices(
  workspaceId: string,
  onChange: (invoices: InvoiceRecord[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  return onSnapshot(
    query(collection(db, 'workspaces', workspaceId, 'invoices'), orderBy('createdAt', 'desc'), limit(100)),
    (snapshot) => onChange(snapshot.docs.map((item) => readInvoice(item.id, item.data()))),
    onError,
  )
}

export type { EntryInvoice } from './amounts'

/**
 * The number that continues the series of the tool used before, for the first `kind` invoice in the connected tool:
 * the next one after the newest numbered invoice of that kind from another tool. Null once the connected tool has an
 * invoice of that kind, since it numbers its own series from then on, or when there is no number to continue.
 * `invoices` is newest first, as subscribeToInvoices gives them.
 */
export function continuedInvoiceNumber(
  invoices: readonly InvoiceRecord[],
  connectorId: string,
  kind: InvoiceKind,
  issueDay: string,
): { number: string; previous: InvoiceRecord } | null {
  const numbered = invoices.filter((invoice) => invoice.kind === kind && invoice.number !== null)
  if (numbered.some((invoice) => invoice.provider === connectorId)) return null
  const previous = numbered[0]
  if (!previous?.number) return null
  const number = nextInvoiceNumber(previous.number, previous.issueDay, issueDay)
  return number ? { number, previous } : null
}

/** Owners and managers: which of the report's entries are invoiced, keyed by entry ID. */
export async function loadInvoicedEntries(
  workspaceId: string,
  filters: Pick<ReportFilters, 'startDay' | 'endDay'>,
): Promise<Map<string, EntryInvoice>> {
  const [start, end] = reportRange(filters)
  const snapshot = await getDocs(
    query(
      collection(db, 'workspaces', workspaceId, 'invoicedEntries'),
      where('startAt', '>=', Timestamp.fromDate(start)),
      where('startAt', '<', Timestamp.fromDate(end)),
    ),
  )
  const invoiced = new Map<string, EntryInvoice>()
  for (const item of snapshot.docs) {
    const data = item.data()
    const status = data.status
    if (status === 'ok' || status === 'changed' || status === 'ignored' || status === 'pending') {
      invoiced.set(item.id, { number: optionalText(data.correctionNumber) ?? optionalText(data.invoiceNumber), status })
    }
  }
  return invoiced
}

function safeUrl(value: unknown): string | null {
  return typeof value === 'string' && value.startsWith('https://') ? value : null
}

/**
 * The link that opens an invoice in its tool. Fakturownia invoices created before links were stored have only a share
 * token, which opens on the account's own address.
 */
export function invoiceUrl(invoice: InvoiceRecord, connection: InvoicingConnection | null): string | null {
  if (invoice.url) return invoice.url
  if (
    invoice.token &&
    invoice.provider === LEGACY_PROVIDER &&
    connection?.connectorId === LEGACY_PROVIDER &&
    /^[a-z0-9-]+\.fakturownia\.pl$/.test(connection.accountLabel)
  ) {
    return `https://${connection.accountLabel}/invoice/${encodeURIComponent(invoice.token)}`
  }
  return null
}

// ---------------------------------------------------------------------------------------------------------------------
// Callables

/** Every connector the Functions offer, for Settings and for what the Invoices page can create. */
export async function listInvoicingConnectors(workspaceId: string): Promise<InvoicingConnector[]> {
  const result = await callFunction<object, { connectors: InvoicingConnector[] }>('listInvoicingConnectors', {
    workspaceId,
  })
  return result.connectors
}

export async function connectInvoicing(
  workspaceId: string,
  connectorId: string,
  credentials: Record<string, string>,
): Promise<void> {
  await callFunction('connectInvoicing', { workspaceId, connectorId, credentials })
}

export async function disconnectInvoicing(workspaceId: string, connectorId: string): Promise<void> {
  await callFunction('disconnectInvoicing', { workspaceId, connectorId })
}

export type InvoiceDraft = {
  workspaceId: string
  clientId: string
  startDay: string
  endDay: string
  timezone: string
  grouping: LineGrouping
  kind: InvoiceKind
  taxRate: InvoiceTaxRate
  singleLineName: string
  noProjectName: string
}

export type InvoicePreview = {
  currency: string | null
  missing: MissingInvoiceField[]
  lines: Omit<InvoiceLine, 'entryIds'>[]
  totalNetMinor: number
  entryIds: string[]
  skipped: { noAmount: number; otherCurrency: number; invoiced: number }
}

export function previewInvoice(draft: InvoiceDraft): Promise<InvoicePreview> {
  return callFunction<InvoiceDraft, InvoicePreview>('previewInvoice', draft)
}

export type CreatedInvoice = { invoiceId: string; number: string; externalId: number | string; provider: string }

/**
 * The owner's choices for a new invoice: their chosen number (null lets the tool number it), the reason for a `zw`
 * exemption, and whether the tool sends the invoice to KSeF at once.
 */
export type InvoiceOptions = {
  number: string | null
  exemptionId: string | null
  /** The legal basis in the owner's words, with the reason `OTHER_EXEMPTION_ID`. */
  exemptionText: string | null
  sendToKsef: boolean
}

/** Creates the previewed invoice. */
export function createInvoice(
  draft: InvoiceDraft,
  entryIds: string[],
  options: InvoiceOptions,
): Promise<CreatedInvoice> {
  return callFunction<InvoiceDraft & InvoiceOptions & { entryIds: string[] }, CreatedInvoice>('createInvoice', {
    ...draft,
    ...options,
    entryIds,
  })
}

/** The reasons for a VAT exemption the connected tool offers, for its `zw` rate. */
export async function listInvoicingExemptions(workspaceId: string): Promise<ExemptionReason[]> {
  const result = await callFunction<object, { exemptions: ExemptionReason[] }>('listInvoicingExemptions', {
    workspaceId,
  })
  return result.exemptions
}

export async function correctInvoice(
  workspaceId: string,
  invoiceId: string,
  reason: string,
  timezone: string,
  options: CorrectionOptions = { reasonKind: null, sendToKsef: false },
): Promise<CreatedInvoice | null> {
  const result = await callFunction<object, { correction: CreatedInvoice | null }>('correctInvoice', {
    workspaceId,
    invoiceId,
    reason,
    timezone,
    ...(options.reasonKind === null ? {} : { reasonKind: options.reasonKind }),
    ...(options.sendToKsef ? { sendToKsef: true } : {}),
  })
  return result.correction
}

export async function ignoreInvoiceChanges(workspaceId: string, invoiceId: string): Promise<number> {
  const result = await callFunction<object, { ignoredCount: number }>('ignoreInvoiceEntryChanges', {
    workspaceId,
    invoiceId,
  })
  return result.ignoredCount
}

export async function refreshInvoice(workspaceId: string, invoiceId: string): Promise<void> {
  await callFunction('refreshInvoice', { workspaceId, invoiceId })
}

const INVOICING_REASONS = [
  'notConnected',
  'busy',
  'clientNotFound',
  'missingBilling',
  'noCurrency',
  'noEntries',
  'tooManyEntries',
  'previewChanged',
  'invoiceNotFound',
  'notCorrectable',
  'noChanges',
  'numberTaken',
  'exemptionRequired',
  'correctionReasonKindRequired',
  'unknownConnector',
  'otherConnected',
  'notSupported',
  'connector.unauthorized',
  'connector.notFound',
  'connector.validation',
  'connector.noSeller',
  'connector.unavailable',
  'connector.unexpected',
] as const
type InvoicingReason = (typeof INVOICING_REASONS)[number]

/**
 * A message for a failed invoicing call, in the active language, followed by the tool's own validation messages
 * (which name the field to fix, often in Polish). `details.connector` is the tool's name.
 */
export function invoicingErrorMessage(error: unknown): string {
  const details = (error as { details?: unknown } | null)?.details
  const reason = (details as { reason?: unknown } | undefined)?.reason
  if (typeof reason !== 'string' || !(INVOICING_REASONS as readonly string[]).includes(reason)) {
    return readableError(error)
  }
  const connector = (details as { connector?: unknown }).connector
  const message = i18n.t(`invoices.errors.${reason as InvoicingReason}`, {
    connector: typeof connector === 'string' && connector ? connector : i18n.t('invoices.errors.anyConnector'),
  })
  const messages = (details as { messages?: unknown }).messages
  const extra = Array.isArray(messages) ? messages.filter((item): item is string => typeof item === 'string') : []
  return extra.length > 0 ? `${message} ${extra.join('; ')}` : message
}
