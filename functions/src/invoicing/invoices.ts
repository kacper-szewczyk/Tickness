// Invoices in an invoicing tool from billable hours, through one of the connectors in ./connectors. A workspace
// connects at most one tool at a time. See docs/firestore-data-model.md for the documents:
//
// - integrationSecrets/{connectorId}: the connected account's credentials. No web client can read it.
// - integrations/{connectorId}: what the owner sees: the account and the secret's last four characters.
// - invoices/{invoiceId}: one invoice, proforma or correction in the tool (`provider`), with its lines.
// - invoicedEntries/{entryId}: which invoice line an entry is billed on, so it is never invoiced twice, whichever tool
//   it went to, and whether it changed after invoicing.
//
// Documents written before connectors existed are Fakturownia's: their IDs are `fakturownia`, and the code treats a
// missing `provider` as Fakturownia, so they keep working without a migration.
//
// Creating an invoice or a correction takes a short lock on the integration, records the entries as pending, calls
// the tool, and then confirms or removes them, so two requests cannot bill the same entries.

import { randomUUID } from 'node:crypto'
import {
  FieldValue,
  Timestamp,
  type DocumentData,
  type DocumentReference,
  type DocumentSnapshot,
  type Firestore,
} from 'firebase-admin/firestore'
import { WORKSPACE_RATE_ID, readCurrency, readRateMinor, resolveCurrency } from '../../../shared/billableRates'
import {
  type ClientBilling,
  type MissingInvoiceField,
  type PersonBillingDetails,
  missingInvoiceFields,
  readClientBilling,
  readPersonBillingDetails,
} from '../../../shared/clientBilling'
import {
  type InvoiceKind,
  type InvoiceLine,
  type InvoiceTaxRate,
  type InvoiceableEntry,
  type InvoicedEntryState,
  type LineGrouping,
  type LineNames,
  MAX_INVOICE_ENTRIES,
  buildInvoiceLines,
  hoursHundredths,
  invoiceTotalMinor,
  invoicedEntryStatus,
  lineKey,
  lineTotalMinor,
} from '../../../shared/invoicing'
import { ratedEntry } from '../rates/entryRates'
import {
  type ConnectionSummary,
  type ConnectorLine,
  type CorrectionReasonKind,
  type Credentials,
  type ExemptionReason,
  type ExternalId,
  type InvoicingConnector,
  type RecordKind,
  type RemoteInvoice,
  CredentialsError,
  OTHER_EXEMPTION_ID,
  findConnector,
} from './connectors'

/** What a connector gets of a line: never Tickness's own keys or entry IDs. */
function connectorLine({ name, quantityHundredths, priceNetMinor, totalNetMinor }: ConnectorLine): ConnectorLine {
  return { name, quantityHundredths, priceNetMinor, totalNetMinor }
}

/** The connector of invoices and connections stored before there were connectors. */
export const LEGACY_PROVIDER = 'fakturownia'

/** Expected failures, mapped to callable errors in index.ts. */
export type InvoicingErrorCode =
  | 'notConnected'
  | 'unknownConnector'
  | 'otherConnected'
  | 'notSupported'
  | 'busy'
  | 'clientNotFound'
  | 'missingBilling'
  | 'noCurrency'
  | 'noEntries'
  | 'tooManyEntries'
  | 'previewChanged'
  | 'invoiceNotFound'
  | 'notCorrectable'
  | 'noChanges'
  | 'numberTaken'
  | 'exemptionRequired'
  | 'correctionReasonKindRequired'

export class InvoicingError extends Error {
  constructor(
    readonly code: InvoicingErrorCode,
    readonly missing: MissingInvoiceField[] = [],
    /** The tool the error is about, for `otherConnected` and for `notConnected` on an invoice of a known tool. */
    readonly connector: InvoicingConnector | null = null,
  ) {
    super(code)
  }
}

// Longer than the callables' 120 s timeout, so a lock never expires while its request still runs.
const LOCK_MS = 3 * 60 * 1000
// A pending entry older than this belongs to a request that crashed between Fakturownia and Firestore.
const STALE_PENDING_MS = 10 * 60 * 1000
const READ_CHUNK = 300
const WRITE_CHUNK = 400

const secrets = (workspaceRef: DocumentReference) => workspaceRef.collection('integrationSecrets')
const integrationRef = (workspaceRef: DocumentReference, connectorId: string) =>
  workspaceRef.collection('integrations').doc(connectorId)

/** A connected tool and its account's credentials. */
type Connection = { connector: InvoicingConnector; credentials: Credentials }

/** The connection a secrets document holds, or `null` for an unknown tool or credentials that are not valid. */
function readConnection(secret: DocumentSnapshot): Connection | null {
  const connector = findConnector(secret.id)
  if (!connector || !secret.exists) return null
  try {
    return { connector, credentials: connector.readCredentials(secret.data() ?? {}) }
  } catch (error) {
    if (error instanceof CredentialsError) return null
    throw error
  }
}

/** The tool a stored invoice went to. */
/** What an invoice record is; records written before kinds were stored are VAT invoices. */
export function recordKind(invoice: DocumentData): RecordKind {
  return invoice.kind === 'proforma' || invoice.kind === 'correction' ? invoice.kind : 'vat'
}

export function invoiceProvider(invoice: DocumentData): string {
  return typeof invoice.provider === 'string' && invoice.provider ? invoice.provider : LEGACY_PROVIDER
}

// ---------------------------------------------------------------------------------------------------------------------
// Connecting

/**
 * Verifies the credentials with the tool, then stores them. Only one tool can be connected at a time: connecting
 * another one fails with `otherConnected` until the owner disconnects it. Connecting the same tool again replaces its
 * credentials. Throws CredentialsError for a value that is not valid, and ConnectorError when the tool refuses them.
 */
export async function connectInvoicing(
  db: Firestore,
  workspaceRef: DocumentReference,
  connectorId: string,
  input: Record<string, unknown>,
  uid: string,
): Promise<ConnectionSummary> {
  const connector = findConnector(connectorId)
  if (!connector) throw new InvoicingError('unknownConnector')
  const credentials = connector.readCredentials(input)
  const assertNoOther = (documents: DocumentSnapshot[]) => {
    const other = documents.find((document) => document.id !== connector.id)
    if (other) throw new InvoicingError('otherConnected', [], findConnector(other.id) ?? null)
  }
  // Checked before calling the tool and again when storing, so two owners cannot connect two tools at once.
  assertNoOther((await secrets(workspaceRef).get()).docs)
  await connector.verify(credentials)
  const summary = connector.summary(credentials)
  await db.runTransaction(async (transaction) => {
    assertNoOther((await transaction.get(secrets(workspaceRef))).docs)
    transaction.set(secrets(workspaceRef).doc(connector.id), {
      ...credentials,
      updatedAt: FieldValue.serverTimestamp(),
    })
    transaction.set(
      integrationRef(workspaceRef, connector.id),
      {
        provider: connector.id,
        ...summary,
        connectedBy: uid,
        connectedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    )
  })
  return summary
}

/**
 * Removes the credentials and the connection. Invoices and invoiced entries stay, so nothing is billed twice after
 * reconnecting or switching to another tool.
 */
export async function disconnectInvoicing(
  db: Firestore,
  workspaceRef: DocumentReference,
  connectorId: string,
): Promise<void> {
  if (!findConnector(connectorId)) throw new InvoicingError('unknownConnector')
  const batch = db.batch()
  batch.delete(secrets(workspaceRef).doc(connectorId))
  batch.delete(integrationRef(workspaceRef, connectorId))
  await batch.commit()
}

/** The connected tool, or the one an invoice went to when `connectorId` is given; `notConnected` otherwise. */
function pickConnection(documents: DocumentSnapshot[], connectorId: string | null): Connection {
  for (const document of documents) {
    const connection = readConnection(document)
    if (connection && (connectorId === null || connection.connector.id === connectorId)) return connection
  }
  throw new InvoicingError('notConnected', [], connectorId === null ? null : (findConnector(connectorId) ?? null))
}

async function withInvoicingLock<T>(
  db: Firestore,
  workspaceRef: DocumentReference,
  connectorId: string | null,
  work: (connection: Connection) => Promise<T>,
): Promise<T> {
  const lockId = randomUUID()
  const connection = await db.runTransaction(async (transaction) => {
    const documents = (await transaction.get(secrets(workspaceRef))).docs
    const picked = pickConnection(documents, connectorId)
    const secret = documents.find((document) => document.id === picked.connector.id)!
    const lockedUntil = secret.get('lockedUntil') as Timestamp | undefined
    if (lockedUntil && lockedUntil.toMillis() > Date.now()) throw new InvoicingError('busy')
    transaction.update(secret.ref, { lockId, lockedUntil: Timestamp.fromMillis(Date.now() + LOCK_MS) })
    return picked
  })
  const ref = secrets(workspaceRef).doc(connection.connector.id)
  try {
    return await work(connection)
  } finally {
    await db.runTransaction(async (transaction) => {
      const secret = await transaction.get(ref)
      if (secret.exists && secret.get('lockId') === lockId) {
        transaction.update(ref, { lockId: FieldValue.delete(), lockedUntil: FieldValue.delete() })
      }
    })
  }
}

async function readConnectionOf(workspaceRef: DocumentReference, connectorId: string | null): Promise<Connection> {
  return pickConnection((await secrets(workspaceRef).get()).docs, connectorId)
}

// ---------------------------------------------------------------------------------------------------------------------
// Preview and create

export type InvoiceRequest = {
  clientId: string
  startMs: number
  endMs: number
  /** The first and last day of the period, in the owner's time zone; the last one is the sell date. */
  startDay: string
  endDay: string
  /** Today in the owner's time zone: the issue date. */
  issueDay: string
  timezone: string
  grouping: LineGrouping
  kind: InvoiceKind
  taxRate: InvoiceTaxRate
  names: LineNames
}

type CandidateEntry = InvoiceableEntry & { startAt: Timestamp; currency: string }

type InvoiceClient = {
  name: string
  billing: ClientBilling | undefined
  person: PersonBillingDetails | undefined
}

export type InvoicePreview = {
  currency: string | null
  missing: MissingInvoiceField[]
  lines: Omit<InvoiceLine, 'entryIds'>[]
  totalNetMinor: number
  entryIds: string[]
  /** Completed billable entries of the client left out: no amount, billed in another currency, or already invoiced. */
  skipped: { noAmount: number; otherCurrency: number; invoiced: number }
}

async function readClient(workspaceRef: DocumentReference, clientId: string): Promise<InvoiceClient> {
  const client = await workspaceRef.collection('clients').doc(clientId).get()
  if (!client.exists) throw new InvoicingError('clientNotFound')
  const billing = readClientBilling(client.get('billing'))
  let person: PersonBillingDetails | undefined
  if (billing?.buyerType === 'person') {
    const details = await workspaceRef.collection('clientPersonBilling').doc(clientId).get()
    person = readPersonBillingDetails(details.data() ?? {})
  }
  const name = client.get('name')
  return { name: typeof name === 'string' ? name : '', billing, person }
}

function isActiveInvoicedEntry(data: DocumentData | undefined): boolean {
  if (!data) return false
  if (data.status !== 'pending') return true
  const updatedAt = data.updatedAt as Timestamp | undefined
  return !updatedAt || Date.now() - updatedAt.toMillis() < STALE_PENDING_MS
}

async function loadCandidates(
  db: Firestore,
  workspaceRef: DocumentReference,
  request: Pick<InvoiceRequest, 'clientId' | 'startMs' | 'endMs'>,
  client: InvoiceClient,
): Promise<{ currency: string | null; entries: CandidateEntry[]; skipped: InvoicePreview['skipped'] }> {
  const workspaceRate = await workspaceRef.collection('rates').doc(WORKSPACE_RATE_ID).get()
  const currency = resolveCurrency(client.billing?.currency, workspaceRate.get('currency'))
  const snapshot = await workspaceRef
    .collection('timeEntries')
    .where('clientId', '==', request.clientId)
    .where('startAt', '>=', Timestamp.fromMillis(request.startMs))
    .where('startAt', '<', Timestamp.fromMillis(request.endMs))
    .orderBy('startAt')
    .limit(MAX_INVOICE_ENTRIES + 1)
    .get()
  if (snapshot.size > MAX_INVOICE_ENTRIES) throw new InvoicingError('tooManyEntries')

  const rated = snapshot.docs.flatMap((document) => {
    const data = document.data()
    const entry = ratedEntry(data)
    return entry ? [{ id: document.id, data, entry }] : []
  })
  const skipped = { noAmount: 0, otherCurrency: 0, invoiced: 0 }
  const entries: CandidateEntry[] = []
  for (let index = 0; index < rated.length; index += READ_CHUNK) {
    const chunk = rated.slice(index, index + READ_CHUNK)
    const [rates, invoiced] = await Promise.all([
      db.getAll(...chunk.map(({ id }) => workspaceRef.collection('entryRates').doc(id))),
      db.getAll(...chunk.map(({ id }) => workspaceRef.collection('invoicedEntries').doc(id))),
    ])
    for (const [position, { id, data, entry }] of chunk.entries()) {
      if (isActiveInvoicedEntry(invoiced[position].data())) {
        skipped.invoiced += 1
        continue
      }
      const rate = rates[position].data()
      const hourlyRateMinor = readRateMinor(rate?.hourlyRateMinor)
      const entryCurrency = readCurrency(rate?.currency)
      if (hourlyRateMinor === null || !entryCurrency || hourlyRateMinor === 0) {
        skipped.noAmount += 1
        continue
      }
      if (entryCurrency !== currency) {
        skipped.otherCurrency += 1
        continue
      }
      entries.push({
        id,
        startAt: entry.startAt,
        currency: entryCurrency,
        projectId: entry.projectId,
        projectName: typeof data.projectName === 'string' ? data.projectName : '',
        taskId: typeof data.taskId === 'string' && data.taskId ? data.taskId : null,
        taskName: typeof data.taskName === 'string' ? data.taskName : '',
        durationSeconds: entry.durationSeconds,
        hourlyRateMinor,
      })
    }
  }
  return { currency, entries, skipped }
}

function withoutEntryIds(lines: InvoiceLine[]): Omit<InvoiceLine, 'entryIds'>[] {
  return lines.map(({ entryIds: _entryIds, ...line }) => line)
}

/** `connector` decides which billing details are required; without one, the general rules apply. */
async function buildPreview(
  db: Firestore,
  workspaceRef: DocumentReference,
  request: InvoiceRequest,
  connector: InvoicingConnector | null,
): Promise<{ preview: InvoicePreview; client: InvoiceClient; lines: InvoiceLine[]; entries: CandidateEntry[] }> {
  const client = await readClient(workspaceRef, request.clientId)
  const { currency, entries, skipped } = await loadCandidates(db, workspaceRef, request, client)
  const lines = buildInvoiceLines(entries, request.grouping, request.names)
  const entryIds = lines.flatMap((line) => line.entryIds).sort()
  const missingFields = connector ? connector.missingBuyerFields : missingInvoiceFields
  return {
    preview: {
      currency,
      missing: missingFields(client.billing, client.person),
      lines: withoutEntryIds(lines),
      totalNetMinor: invoiceTotalMinor(lines),
      entryIds,
      skipped,
    },
    client,
    lines,
    entries,
  }
}

/**
 * What an invoice for a client and period would contain, with the billing details the connected tool needs. Nothing
 * is written.
 */
export async function previewInvoice(
  db: Firestore,
  workspaceRef: DocumentReference,
  request: InvoiceRequest,
): Promise<InvoicePreview> {
  const connection = await readConnectionOf(workspaceRef, null).catch((error: unknown) => {
    if (error instanceof InvoicingError) return null
    throw error
  })
  return (await buildPreview(db, workspaceRef, request, connection?.connector ?? null)).preview
}

async function writeInChunks<T>(
  db: Firestore,
  items: readonly T[],
  write: (batch: FirebaseFirestore.WriteBatch, item: T) => void,
): Promise<void> {
  for (let index = 0; index < items.length; index += WRITE_CHUNK) {
    const batch = db.batch()
    for (const item of items.slice(index, index + WRITE_CHUNK)) write(batch, item)
    await batch.commit()
  }
}

export type CreatedInvoice = { invoiceId: string; number: string; externalId: ExternalId; provider: string }

/** The fields an invoice record keeps from the tool. */
function remoteFields(remote: RemoteInvoice) {
  return {
    externalId: remote.externalId,
    number: remote.number,
    govStatus: remote.govStatus,
    govId: remote.govId,
    url: remote.url,
  }
}

/** The owner's choices for a new invoice, beyond what the preview shows. */
export type InvoiceOptions = {
  /**
   * The number the owner chose, such as one that continues the series of the tool used before; null lets the tool
   * number the invoice.
   */
  number: string | null
  /** The tool's ID of the reason for a `zw` exemption, for a tool with `exemptions`. Ignored at any other rate. */
  exemptionId: string | null
  /** The legal basis in the owner's words, with the reason `OTHER_EXEMPTION_ID`. Ignored with any other reason. */
  exemptionText: string | null
  /** Send the invoice to KSeF as soon as the tool creates it, for a tool with `sendToKsef`. */
  sendToKsef: boolean
}

const NO_OPTIONS: InvoiceOptions = { number: null, exemptionId: null, exemptionText: null, sendToKsef: false }

/** The owner's choices for a correction, beyond the reason in their own words. */
export type CorrectionOptions = {
  /** The kind of reason, for a tool with `correctionReasonKinds`; required there, refused elsewhere. */
  reasonKind: CorrectionReasonKind | null
  /** Send the correction to KSeF as soon as the tool creates it, for a tool with `sendToKsef`. */
  sendToKsef: boolean
}

const NO_CORRECTION_OPTIONS: CorrectionOptions = { reasonKind: null, sendToKsef: false }

/**
 * Creates the invoice in the connected tool and records it. `expectedEntryIds` are the entries the owner saw in the
 * preview; if the entries changed since, nothing is created, so the invoice always matches what was previewed. A
 * number already given to an invoice of the same kind in Tickness is refused (`numberTaken`), whichever tool issued
 * it.
 */
export async function createInvoice(
  db: Firestore,
  workspaceRef: DocumentReference,
  request: InvoiceRequest,
  expectedEntryIds: readonly string[],
  uid: string,
  options: InvoiceOptions = NO_OPTIONS,
): Promise<CreatedInvoice> {
  const { number, sendToKsef } = options
  const exemptionId = request.taxRate === 'zw' ? options.exemptionId : null
  const exemptionText = exemptionId === OTHER_EXEMPTION_ID ? options.exemptionText : null
  return withInvoicingLock(db, workspaceRef, null, async ({ connector, credentials }) => {
    if (
      !connector.kinds.includes(request.kind) ||
      !connector.taxRates.includes(request.taxRate) ||
      (sendToKsef && !connector.sendToKsef)
    ) {
      throw new InvoicingError('notSupported', [], connector)
    }
    if (
      connector.exemptions &&
      request.taxRate === 'zw' &&
      (!exemptionId || (exemptionId === OTHER_EXEMPTION_ID && !exemptionText))
    ) {
      throw new InvoicingError('exemptionRequired', [], connector)
    }
    if (number !== null) {
      const taken = await workspaceRef
        .collection('invoices')
        .where('kind', '==', request.kind)
        .where('number', '==', number)
        .limit(1)
        .get()
      if (!taken.empty) throw new InvoicingError('numberTaken')
    }
    const { preview, client, lines, entries } = await buildPreview(db, workspaceRef, request, connector)
    if (preview.missing.length > 0 || !client.billing) throw new InvoicingError('missingBilling', preview.missing)
    if (!preview.currency) throw new InvoicingError('noCurrency')
    if (
      request.kind === 'proforma' &&
      connector.proformaCurrencies &&
      !connector.proformaCurrencies.includes(preview.currency)
    ) {
      throw new InvoicingError('notSupported', [], connector)
    }
    if (lines.length === 0) throw new InvoicingError('noEntries')
    const expected = [...expectedEntryIds].sort()
    if (expected.length !== preview.entryIds.length || expected.some((id, i) => id !== preview.entryIds[i])) {
      throw new InvoicingError('previewChanged')
    }

    const invoiceRef = workspaceRef.collection('invoices').doc()
    const entryLine = new Map(lines.flatMap((line) => line.entryIds.map((id) => [id, line.key] as const)))
    const pendingEntries = entries.filter((entry) => entryLine.has(entry.id))
    await invoiceRef.set({
      provider: connector.id,
      status: 'creating',
      kind: request.kind,
      clientId: request.clientId,
      clientName: client.name,
      startDay: request.startDay,
      endDay: request.endDay,
      issueDay: request.issueDay,
      timezone: request.timezone,
      grouping: request.grouping,
      taxRate: request.taxRate,
      ...(connector.exemptions && exemptionId ? { exemptionId } : {}),
      ...(connector.exemptions && exemptionText ? { exemptionText } : {}),
      ...(connector.sendToKsef ? { sendToKsef } : {}),
      currency: preview.currency,
      lines: withoutEntryIds(lines),
      totalNetMinor: preview.totalNetMinor,
      entryCount: pendingEntries.length,
      changedCount: 0,
      createdBy: uid,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    })
    await writeInChunks(db, pendingEntries, (batch, entry) => {
      batch.set(workspaceRef.collection('invoicedEntries').doc(entry.id), {
        provider: connector.id,
        invoiceId: invoiceRef.id,
        invoiceNumber: null,
        invoiceKind: request.kind,
        clientId: request.clientId,
        startAt: entry.startAt,
        grouping: request.grouping,
        lineKey: entryLine.get(entry.id),
        billedDurationSeconds: entry.durationSeconds,
        status: 'pending',
        current: { belongs: true, durationSeconds: entry.durationSeconds },
        ignored: null,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      })
    })

    let created: RemoteInvoice
    try {
      created = await connector.createInvoice(credentials, {
        kind: request.kind,
        issueDay: request.issueDay,
        sellDay: request.endDay,
        currency: preview.currency,
        taxRate: request.taxRate,
        exemptionId: connector.exemptions ? exemptionId : null,
        exemptionText: connector.exemptions ? exemptionText : null,
        sendToKsef,
        number,
        buyer: { clientName: client.name, billing: client.billing, person: client.person },
        lines: lines.map(connectorLine),
      })
    } catch (error) {
      await writeInChunks(db, pendingEntries, (batch, entry) =>
        batch.delete(workspaceRef.collection('invoicedEntries').doc(entry.id)),
      )
      await invoiceRef.delete()
      throw error
    }

    // A tool that takes only a counter builds the rest of the number from its own series, which may not match the
    // number the owner chose: the record keeps the chosen one, so the Invoices page can point the difference out.
    await invoiceRef.update({
      status: 'issued',
      ...remoteFields(created),
      ...(number !== null && created.number !== number ? { expectedNumber: number } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    })
    await writeInChunks(db, pendingEntries, (batch, entry) =>
      batch.update(workspaceRef.collection('invoicedEntries').doc(entry.id), {
        status: 'ok',
        invoiceNumber: created.number,
        updatedAt: FieldValue.serverTimestamp(),
      }),
    )
    await integrationRef(workspaceRef, connector.id).set({ lastTaxRate: request.taxRate }, { merge: true })
    return { invoiceId: invoiceRef.id, number: created.number, externalId: created.externalId, provider: connector.id }
  })
}

/**
 * The reasons for a VAT exemption the connected tool offers, for its `zw` rate. Empty for a tool that takes the reason
 * from its own settings.
 */
export async function listExemptions(workspaceRef: DocumentReference): Promise<ExemptionReason[]> {
  const { connector, credentials } = await readConnectionOf(workspaceRef, null)
  if (!connector.exemptions || !connector.listExemptions) return []
  return connector.listExemptions(credentials)
}

/**
 * Reads the invoice back from its tool: its number and KSeF status and number. Fails with `notConnected` while that
 * tool is not the connected one.
 */
export async function refreshInvoice(
  workspaceRef: DocumentReference,
  invoiceId: string,
): Promise<{ number: string; govStatus: string | null; govId: string | null }> {
  const invoiceRef = workspaceRef.collection('invoices').doc(invoiceId)
  const invoice = (await invoiceRef.get()).data()
  const externalId = invoice?.externalId
  if (!invoice || (typeof externalId !== 'number' && typeof externalId !== 'string')) {
    throw new InvoicingError('invoiceNotFound')
  }
  const { connector, credentials } = await readConnectionOf(workspaceRef, invoiceProvider(invoice))
  const remote = await connector.getInvoice(credentials, externalId, recordKind(invoice))
  await invoiceRef.update({
    number: remote.number,
    govStatus: remote.govStatus,
    govId: remote.govId,
    // Older Fakturownia records have only the share token; keep it, and add the link once the tool returns one.
    ...(remote.url ? { url: remote.url } : {}),
    updatedAt: FieldValue.serverTimestamp(),
  })
  return { number: remote.number, govStatus: remote.govStatus, govId: remote.govId }
}

// ---------------------------------------------------------------------------------------------------------------------
// Changes after invoicing

/** Where an entry stands against its invoice line now: whether it still belongs to the line, and for how long. */
export function currentInvoicedState(
  invoiced: DocumentData,
  entryData: DocumentData | undefined,
  entryRate: DocumentData | undefined,
): InvoicedEntryState {
  const entry = ratedEntry(entryData)
  const hourlyRateMinor = readRateMinor(entryRate?.hourlyRateMinor)
  if (!entry || hourlyRateMinor === null || entry.clientId !== invoiced.clientId) {
    return { belongs: false, durationSeconds: entry?.durationSeconds ?? 0 }
  }
  const taskId = typeof entryData?.taskId === 'string' && entryData.taskId ? entryData.taskId : null
  const key = lineKey({ projectId: entry.projectId, taskId, hourlyRateMinor }, invoiced.grouping as LineGrouping)
  return { belongs: key === invoiced.lineKey, durationSeconds: entry.durationSeconds }
}

function sameState(a: unknown, b: InvoicedEntryState): boolean {
  if (!a || typeof a !== 'object') return false
  const state = a as Record<string, unknown>
  return state.belongs === b.belongs && state.durationSeconds === b.durationSeconds
}

async function updateChangedCount(workspaceRef: DocumentReference, invoiceId: string): Promise<void> {
  const changed = await workspaceRef
    .collection('invoicedEntries')
    .where('invoiceId', '==', invoiceId)
    .where('status', '==', 'changed')
    .count()
    .get()
  await workspaceRef
    .collection('invoices')
    .doc(invoiceId)
    .update({ changedCount: changed.data().count, updatedAt: FieldValue.serverTimestamp() })
}

/**
 * Compares an invoiced entry with what its invoice bills and flags it as changed when they differ. Runs after the
 * entry's rate snapshot is updated, from the time entry trigger and after a recalculation of amounts.
 */
export async function refreshInvoicedEntry(
  db: Firestore,
  workspaceRef: DocumentReference,
  entryId: string,
  entryData?: DocumentData | null,
): Promise<'none' | 'unchanged' | 'updated'> {
  const invoicedRef = workspaceRef.collection('invoicedEntries').doc(entryId)
  const invoiced = (await invoicedRef.get()).data()
  if (!invoiced || invoiced.status === 'pending') return 'none'
  const [entry, rate] = await Promise.all([
    entryData === undefined ? workspaceRef.collection('timeEntries').doc(entryId).get() : null,
    workspaceRef.collection('entryRates').doc(entryId).get(),
  ])
  const data = entryData === undefined ? entry?.data() : (entryData ?? undefined)
  const current = currentInvoicedState(invoiced, data, rate.data())
  const ignored =
    invoiced.ignored && typeof invoiced.ignored === 'object' ? (invoiced.ignored as InvoicedEntryState) : null
  const status = invoicedEntryStatus(invoiced.billedDurationSeconds as number, current, ignored)
  if (status === invoiced.status && sameState(invoiced.current, current)) return 'unchanged'
  await invoicedRef.update({
    status,
    current,
    ...(status === 'ok' ? { ignored: null } : {}),
    updatedAt: FieldValue.serverTimestamp(),
  })
  if (status !== invoiced.status) await updateChangedCount(workspaceRef, invoiced.invoiceId as string)
  return 'updated'
}

/** Keeps the invoice as it is: changed entries become `ignored` until they change again. */
export async function ignoreInvoiceChanges(
  db: Firestore,
  workspaceRef: DocumentReference,
  invoiceId: string,
): Promise<number> {
  const invoice = await workspaceRef.collection('invoices').doc(invoiceId).get()
  if (!invoice.exists) throw new InvoicingError('invoiceNotFound')
  const changed = await workspaceRef
    .collection('invoicedEntries')
    .where('invoiceId', '==', invoiceId)
    .where('status', '==', 'changed')
    .get()
  await writeInChunks(db, changed.docs, (batch, document) =>
    batch.update(document.ref, {
      status: 'ignored',
      ignored: document.get('current'),
      updatedAt: FieldValue.serverTimestamp(),
    }),
  )
  await updateChangedCount(workspaceRef, invoiceId)
  return changed.size
}

type StoredLine = Omit<InvoiceLine, 'entryIds'>

function readStoredLines(value: unknown): StoredLine[] {
  return Array.isArray(value) ? (value as StoredLine[]) : []
}

/**
 * Issues a correction invoice in the invoice's tool for the changed entries of a VAT invoice. Each affected line is
 * corrected from what it bills now to what its entries add up to now, at the line's unit price. Entries that no longer
 * belong to their line (deleted, no longer billable, moved to another client, project, task or rate) leave the invoice
 * and can be invoiced again; the others are billed as they are now. Needs the invoice's tool to be connected.
 */
export async function correctInvoice(
  db: Firestore,
  workspaceRef: DocumentReference,
  invoiceId: string,
  reason: string,
  issueDay: string,
  uid: string,
  options: CorrectionOptions = NO_CORRECTION_OPTIONS,
): Promise<CreatedInvoice | null> {
  const { reasonKind, sendToKsef } = options
  const invoiceRef = workspaceRef.collection('invoices').doc(invoiceId)
  const stored = (await invoiceRef.get()).data()
  if (!stored) throw new InvoicingError('invoiceNotFound')
  return withInvoicingLock(db, workspaceRef, invoiceProvider(stored), async ({ connector, credentials }) => {
    const invoice = (await invoiceRef.get()).data()
    if (!invoice) throw new InvoicingError('invoiceNotFound')
    const externalId = invoice.externalId as unknown
    if (
      invoice.kind !== 'vat' ||
      invoice.status !== 'issued' ||
      (typeof externalId !== 'number' && typeof externalId !== 'string')
    ) {
      throw new InvoicingError('notCorrectable')
    }
    if (
      !connector.corrections ||
      !connector.createCorrection ||
      (sendToKsef && !connector.sendToKsef) ||
      (reasonKind !== null && !connector.correctionReasonKinds) ||
      (connector.correctionCurrencies !== null && !connector.correctionCurrencies.includes(invoice.currency as string))
    ) {
      throw new InvoicingError('notSupported', [], connector)
    }
    if (connector.correctionReasonKinds && reasonKind === null) {
      throw new InvoicingError('correctionReasonKindRequired', [], connector)
    }
    const changed = await workspaceRef
      .collection('invoicedEntries')
      .where('invoiceId', '==', invoiceId)
      .where('status', '==', 'changed')
      .get()
    if (changed.empty) throw new InvoicingError('noChanges')

    const lines = readStoredLines(invoice.lines)
    const deltas = new Map<string, number>()
    for (const document of changed.docs) {
      const current = document.get('current') as InvoicedEntryState
      const billed = document.get('billedDurationSeconds') as number
      const after = current.belongs ? current.durationSeconds : 0
      const key = document.get('lineKey') as string
      deltas.set(key, (deltas.get(key) ?? 0) + after - billed)
    }
    const corrected = lines.flatMap((line) => {
      const delta = deltas.get(line.key)
      if (delta === undefined) return []
      const durationSeconds = Math.max(0, line.durationSeconds + delta)
      const quantityHundredths = hoursHundredths(durationSeconds)
      return [
        {
          before: line,
          after: {
            ...line,
            durationSeconds,
            quantityHundredths,
            totalNetMinor: lineTotalMinor(quantityHundredths, line.priceNetMinor),
          },
        },
      ]
    })
    const tax = invoice.taxRate as InvoiceTaxRate
    const changedLines = corrected.filter(({ before, after }) => before.quantityHundredths !== after.quantityHundredths)
    const afterLines = lines.map((line) => corrected.find(({ before }) => before.key === line.key)?.after ?? line)
    const exemptionId = typeof invoice.exemptionId === 'string' ? invoice.exemptionId : null

    const correctionRef = workspaceRef.collection('invoices').doc()
    let created: RemoteInvoice | null = null
    // Changes that do not move a line's rounded quantity need no correction document, only new records.
    if (changedLines.length > 0) {
      created = await connector.createCorrection(credentials, {
        externalId,
        reason,
        reasonKind,
        issueDay,
        currency: invoice.currency as string,
        taxRate: tax,
        sendToKsef,
        lines: changedLines.map(({ before, after }) => ({
          before: connectorLine(before),
          after: connectorLine(after),
        })),
        allLines: afterLines.map(connectorLine),
        exemptionId,
        exemptionText: exemptionId !== null && typeof invoice.exemptionText === 'string' ? invoice.exemptionText : null,
      })
      const totalNetMinor = corrected.reduce(
        (total, { before, after }) => total + after.totalNetMinor - before.totalNetMinor,
        0,
      )
      await correctionRef.set({
        provider: connector.id,
        status: 'issued',
        kind: 'correction',
        correctsInvoiceId: invoiceId,
        correctsNumber: invoice.number ?? null,
        reason,
        ...(connector.correctionReasonKinds ? { reasonKind } : {}),
        ...(connector.sendToKsef ? { sendToKsef } : {}),
        clientId: invoice.clientId,
        clientName: invoice.clientName,
        startDay: invoice.startDay,
        endDay: invoice.endDay,
        issueDay,
        timezone: invoice.timezone,
        grouping: invoice.grouping,
        taxRate: tax,
        currency: invoice.currency,
        lines: corrected.map(({ before, after }) => ({ ...after, before })),
        totalNetMinor,
        entryCount: changed.size,
        changedCount: 0,
        ...remoteFields(created),
        createdBy: uid,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      })
    }

    await writeInChunks(db, changed.docs, (batch, document) => {
      const current = document.get('current') as InvoicedEntryState
      if (!current.belongs) batch.delete(document.ref)
      else {
        batch.update(document.ref, {
          status: 'ok',
          billedDurationSeconds: current.durationSeconds,
          ignored: null,
          ...(created ? { correctionInvoiceId: correctionRef.id, correctionNumber: created.number } : {}),
          updatedAt: FieldValue.serverTimestamp(),
        })
      }
    })
    const removedCount = changed.docs.filter(
      (document) => !(document.get('current') as InvoicedEntryState).belongs,
    ).length
    await invoiceRef.update({
      lines: afterLines,
      totalNetMinor: invoiceTotalMinor(afterLines),
      entryCount: Math.max(0, (typeof invoice.entryCount === 'number' ? invoice.entryCount : 0) - removedCount),
      changedCount: 0,
      ...(created ? { correctionIds: FieldValue.arrayUnion(correctionRef.id) } : {}),
      updatedAt: FieldValue.serverTimestamp(),
    })
    return created
      ? { invoiceId: correctionRef.id, number: created.number, externalId: created.externalId, provider: connector.id }
      : null
  })
}
