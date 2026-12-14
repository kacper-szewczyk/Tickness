// The iFirma connector (https://api.ifirma.pl). Only Cloud Functions call it, signing every request with the account's
// login and its `faktura` API key (./ifirmaAuth.ts), so the key never reaches a browser.
//
// - VAT invoices in PLN go to `fakturakraj.json`, in any other currency to `fakturawaluta.json` with the NBP rate of
//   the business day before the issue date, which iFirma needs from the caller (../nbpRate.ts).
// - Proformas go to `fakturaproformakraj.json`, which has no currency, so they are PLN only (`proformaCurrencies`).
// - The `np` rate (reverse charge, export of services) needs other endpoints and is not offered.
// - Corrections of domestic invoices go to `fakturakraj/korekta/{id}.json` as the invoice's corrected state: every
//   line as it should be. iFirma documents no correction of an invoice in a foreign currency, so those are corrected
//   in iFirma (`correctionCurrencies`).
// - iFirma answers a new invoice with its ID only. Its documented way to read an invoice back is the list of a day's
//   invoices, so the external ID holds the endpoint and the issue day too: `kraj|2026-12-11|1244512`.
// - An invoice number is a counter in a numbering series, so a number the owner chose is sent as its counter; the
//   invoice flow notes it when the full number iFirma builds differs.

import { type ClientBilling, type PersonBillingDetails, missingInvoiceFields } from '../../../../shared/clientBilling'
import { type InvoiceTaxRate, invoiceCounter, minorText, quantityText } from '../../../../shared/invoicing'
import { nbpRateBefore } from '../nbpRate'
import { type IfirmaKeyName, ifirmaAuthHeader } from './ifirmaAuth'
import {
  type ConnectorErrorKind,
  type ConnectorLine,
  type Credentials,
  type ExemptionReason,
  type ExternalId,
  type InvoicingConnector,
  type CorrectionReasonKind,
  type NewCorrection,
  type NewInvoice,
  type RemoteInvoice,
  ConnectorError,
  CredentialsError,
  OTHER_EXEMPTION_ID,
} from './types'

const NAME = 'iFirma'
const REQUEST_TIMEOUT_MS = 20_000
const PRODUCTION_URL = 'https://www.ifirma.pl/iapi'
const KEY: IfirmaKeyName = 'faktura'
/** The most rows of one day's invoices Tickness reads to find one invoice. */
const LIST_PAGE_SIZE = 100
const LIST_MAX_PAGES = 5

/** IFIRMA_API_URL points the Functions at a local mock in the tests. */
export function ifirmaBaseUrl(): string {
  return (process.env.IFIRMA_API_URL || PRODUCTION_URL).replace(/\/+$/, '')
}

/**
 * The iFirma endpoint an invoice went to: a domestic VAT invoice, one in a foreign currency, a proforma, or a
 * correction of a domestic invoice.
 */
export type IfirmaDocument = 'kraj' | 'waluta' | 'proforma' | 'korekta'

const CREATE_PATH: Record<Exclude<IfirmaDocument, 'korekta'>, string> = {
  kraj: '/fakturakraj.json',
  waluta: '/fakturawaluta.json',
  proforma: '/fakturaproformakraj.json',
}

/** Where a new invoice goes. Throws a validation error for a proforma in a currency other than PLN. */
export function ifirmaDocument(invoice: Pick<NewInvoice, 'kind' | 'currency'>): Exclude<IfirmaDocument, 'korekta'> {
  const pln = invoice.currency.toUpperCase() === 'PLN'
  if (invoice.kind === 'proforma') {
    if (!pln) throw new ConnectorError(NAME, 'validation', 0, ['iFirma creates proformas in PLN only.'])
    return 'proforma'
  }
  return pln ? 'kraj' : 'waluta'
}

/** The external ID of an invoice: its endpoint, issue day and iFirma ID, so it can be read back. */
export function ifirmaExternalId(document: IfirmaDocument, issueDay: string, id: string): string {
  return `${document}|${issueDay}|${id}`
}

export function readIfirmaExternalId(externalId: ExternalId): {
  document: IfirmaDocument
  issueDay: string
  id: string
} {
  const match = /^(kraj|waluta|proforma|korekta)\|(\d{4}-\d{2}-\d{2})\|(\d{1,15})$/.exec(String(externalId))
  if (!match) throw new ConnectorError(NAME, 'notFound', 0)
  return { document: match[1] as IfirmaDocument, issueDay: match[2], id: match[3] }
}

/**
 * The legal bases of a VAT exemption iFirma prints on an exempt invoice, for the owner to pick one; iFirma has no list
 * of its own in the API. `other` lets the owner type a basis that is not here.
 */
export const IFIRMA_EXEMPTIONS: readonly ExemptionReason[] = [
  { id: 'art113_1', label: 'art. 113 ust. 1 ustawy o VAT' },
  { id: 'art113_9', label: 'art. 113 ust. 9 ustawy o VAT' },
  { id: 'art43_1_37', label: 'art. 43 ust. 1 pkt 37 ustawy o VAT' },
  { id: 'art43_1_38', label: 'art. 43 ust. 1 pkt 38 ustawy o VAT' },
  { id: 'art43_1_39', label: 'art. 43 ust. 1 pkt 39 ustawy o VAT' },
  { id: 'art43_1_40', label: 'art. 43 ust. 1 pkt 40 ustawy o VAT' },
  { id: OTHER_EXEMPTION_ID, label: '' },
]

/** The legal basis of an exempt invoice: a listed one by its ID, or the owner's own words. */
export function ifirmaLegalBasis(invoice: Pick<NewCorrection, 'exemptionId' | 'exemptionText'>): string {
  if (invoice.exemptionId === OTHER_EXEMPTION_ID) {
    const text = invoice.exemptionText?.trim() ?? ''
    if (text) return text
  } else {
    const listed = IFIRMA_EXEMPTIONS.find((reason) => reason.id === invoice.exemptionId && reason.label)
    if (listed) return listed.label
  }
  throw new ConnectorError(NAME, 'validation', 0, ['Choose the legal basis of the VAT exemption.'])
}

/** A company's tax ID split as iFirma takes it: an EU VAT number's country prefix apart from the number. */
export function ifirmaTaxId(billing: Extract<ClientBilling, { buyerType: 'company' }>): {
  NIP?: string
  PrefiksUE?: string
} {
  const taxId = billing.taxId.replace(/[\s-]/g, '')
  if (billing.taxIdKind === 'none' || !taxId) return {}
  if (billing.taxIdKind === 'euVat') {
    const match = /^([A-Za-z]{2})(.+)$/.exec(taxId)
    if (match) return { PrefiksUE: match[1].toUpperCase(), NIP: match[2] }
  }
  return { NIP: taxId }
}

/** The `Kontrahent` of an invoice. iFirma adds the contractor from it, or matches an existing one by tax ID. */
export function ifirmaContractor(
  clientName: string,
  billing: ClientBilling,
  person: PersonBillingDetails | undefined,
): Record<string, unknown> {
  const country = billing.country.trim().toUpperCase()
  if (billing.buyerType === 'company') {
    return {
      Nazwa: billing.legalName.trim() || clientName,
      ...ifirmaTaxId(billing),
      Ulica: billing.street,
      KodPocztowy: billing.postcode,
      Miejscowosc: billing.city,
      KodKraju: country,
      ...(billing.email.trim() ? { Email: billing.email.trim() } : {}),
      OsobaFizyczna: false,
    }
  }
  return {
    Nazwa:
      [person?.firstName, person?.lastName]
        .map((part) => part?.trim() ?? '')
        .join(' ')
        .trim() || clientName,
    Ulica: person?.street ?? '',
    KodPocztowy: person?.postcode ?? '',
    Miejscowosc: person?.city ?? '',
    KodKraju: country,
    ...(person?.email.trim() ? { Email: person.email.trim() } : {}),
    OsobaFizyczna: true,
  }
}

/** A line's VAT rate as iFirma takes it: a fraction with the `PRC` type, or no rate with `ZW` for an exempt line. */
export function ifirmaRate(tax: InvoiceTaxRate): { StawkaVat: number | null; TypStawkiVat: 'PRC' | 'ZW' } {
  if (tax === 'zw') return { StawkaVat: null, TypStawkiVat: 'ZW' }
  if (tax === 'np') throw new ConnectorError(NAME, 'validation', 0, ['iFirma does not take the np rate from Tickness.'])
  return { StawkaVat: Number(tax) / 100, TypStawkiVat: 'PRC' }
}

/**
 * A line of `Pozycje`. Prices are net (`LiczOd: NET`) and go as decimals, from the same minor units as the preview, so
 * iFirma computes the same net total: quantity × unit price.
 */
export function ifirmaLine(line: ConnectorLine, tax: InvoiceTaxRate, foreign: boolean): Record<string, unknown> {
  return {
    NazwaPelna: line.name,
    ...(foreign ? { NazwaPelnaObca: line.name, JednostkaObca: 'h' } : {}),
    Ilosc: Number(quantityText(line.quantityHundredths)),
    CenaJednostkowa: Number(minorText(line.priceNetMinor)),
    Jednostka: 'h',
    ...ifirmaRate(tax),
    PKWiU: '',
    GTU: 'BRAK',
  }
}

/**
 * The body of a new invoice or proforma. `rate` is the NBP rate, for an invoice in a foreign currency. The fields
 * iFirma requires that Tickness has no setting for take fixed values: payment by transfer, no recipient's signature,
 * not paid yet, and the account's default numbering series.
 */
export function ifirmaInvoice(
  invoice: NewInvoice,
  document: IfirmaDocument,
  rate: number | null,
): Record<string, unknown> {
  let numer: number | null = null
  if (invoice.number !== null) {
    numer = invoiceCounter(invoice.number, invoice.issueDay)
    if (numer === null) {
      throw new ConnectorError(NAME, 'validation', 0, [`iFirma needs a number with a counter, such as 13/12/2026.`])
    }
  }
  const foreign = document === 'waluta'
  return {
    LiczOd: 'NET',
    DataWystawienia: invoice.issueDay,
    ...(document === 'proforma'
      ? { TypFakturyKrajowej: 'SPRZ', NumerZamowienia: `Tickness ${invoice.sellDay}` }
      : { DataSprzedazy: invoice.sellDay, FormatDatySprzedazy: 'MSC', Zaplacono: 0 }),
    ...(foreign
      ? {
          TypSprzedazy: 'KRAJOWA',
          Waluta: invoice.currency.toUpperCase(),
          KursWalutyWidoczny: true,
          KursWalutyZDniaPoprzedzajacegoDzienWystawieniaFaktury: rate,
          Jezyk: 'en',
        }
      : {}),
    SposobZaplaty: 'PRZ',
    RodzajPodpisuOdbiorcy: 'BPO',
    WidocznyNumerGios: false,
    NazwaSeriiNumeracji: 'default',
    Numer: numer,
    ...(invoice.taxRate === 'zw' ? { PodstawaPrawna: ifirmaLegalBasis(invoice) } : {}),
    Pozycje: invoice.lines.map((line) => ifirmaLine(line, invoice.taxRate, foreign)),
    Kontrahent: ifirmaContractor(invoice.buyer.clientName, invoice.buyer.billing, invoice.buyer.person),
  }
}

/** iFirma's reason for a correction (`PowodKorekty`): an error on the invoice, or a reduction such as a discount. */
export const IFIRMA_CORRECTION_REASONS: Record<CorrectionReasonKind, string> = {
  mistake: 'POMYLKI',
  other: 'OBOW_RABAT',
}

const PLN_CORRECTIONS_ONLY = 'iFirma takes corrections of PLN invoices only from Tickness.'

/**
 * The body of a correction. iFirma takes every line of the invoice as it should be (`Pozycje`, at least as many lines
 * as the invoice has), not the changes. Tickness sends the conditions of the correction as met by its issue date
 * (`SpelnionoWarunki`), and prints the owner's reason in the notes. The numbering series is the account's default
 * one for corrections.
 */
export function ifirmaCorrection(correction: NewCorrection): Record<string, unknown> {
  if (correction.currency.toUpperCase() !== 'PLN') {
    throw new ConnectorError(NAME, 'validation', 0, [PLN_CORRECTIONS_ONLY])
  }
  const basis = correction.taxRate === 'zw' ? ifirmaLegalBasis(correction) : null
  return {
    PowodKorekty: IFIRMA_CORRECTION_REASONS[correction.reasonKind ?? 'mistake'],
    PowodKorektyNaWydruku: true,
    SpelnionoWarunki: true,
    DataWystawienia: correction.issueDay,
    SposobZaplaty: 'PRZ',
    RodzajPodpisuOdbiorcy: 'BPO',
    Uwagi: correction.reason,
    Pozycje: correction.allLines.map((line) => ({
      ...ifirmaLine(line, correction.taxRate, false),
      ...(basis === null ? {} : { PodstawaPrawna: basis }),
    })),
  }
}

/** The error kind of an iFirma answer code (`response.Kod`); 0 is success. */
export function ifirmaErrorKind(code: number): ConnectorErrorKind {
  if (code >= 400 && code <= 403) return 'unauthorized'
  if (code === 100) return 'unavailable'
  if ((code >= 101 && code <= 102) || (code >= 200 && code <= 202) || code === 499 || code === 500) return 'validation'
  return 'unexpected'
}

/** The messages of an answer: `Informacja`, which names the field to fix, and any field messages under it. */
export function ifirmaMessages(response: Record<string, unknown>): string[] {
  const texts: string[] = []
  const collect = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) texts.push(value.trim())
    else if (Array.isArray(value)) value.forEach(collect)
    else if (value && typeof value === 'object') Object.values(value).forEach(collect)
  }
  collect(response.Informacja)
  collect(response.Bledy)
  return texts
}

const LIMIT_MESSAGE = 'iFirma allows 100 API requests a minute and 15,000 a day.'

async function request(
  credentials: Credentials,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<Record<string, unknown>> {
  const url = `${ifirmaBaseUrl()}${path}`
  const text = body === undefined ? '' : JSON.stringify(body)
  let response: Response
  try {
    response = await fetch(url, {
      method,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json; charset=UTF-8',
        Authentication: ifirmaAuthHeader({
          url,
          login: credentials.login,
          keyName: KEY,
          keyHex: credentials.invoiceKey,
          body: text,
        }),
      },
      body: body === undefined ? undefined : text,
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch {
    throw new ConnectorError(NAME, 'unavailable', 0)
  }
  let parsed: unknown = null
  try {
    parsed = JSON.parse(await response.text())
  } catch {
    parsed = null
  }
  const answer = (parsed as { response?: unknown } | null)?.response
  const data = answer && typeof answer === 'object' ? (answer as Record<string, unknown>) : null
  if (response.status === 429) throw new ConnectorError(NAME, 'unavailable', 429, [LIMIT_MESSAGE])
  if (data && typeof data.Kod === 'number' && data.Kod !== 0) {
    throw new ConnectorError(NAME, ifirmaErrorKind(data.Kod), response.status, ifirmaMessages(data))
  }
  if (!response.ok) {
    const kind: ConnectorErrorKind =
      response.status === 401 || response.status === 403
        ? 'unauthorized'
        : response.status === 404
          ? 'notFound'
          : response.status >= 500
            ? 'unavailable'
            : 'unexpected'
    throw new ConnectorError(NAME, kind, response.status, data ? ifirmaMessages(data) : [])
  }
  if (!data) throw new ConnectorError(NAME, 'unexpected', response.status)
  return data
}

/** A row of the invoice or proforma list, as Tickness keeps it. */
export function readIfirmaRow(row: unknown, externalId: string): RemoteInvoice | null {
  if (!row || typeof row !== 'object') return null
  const data = row as Record<string, unknown>
  const text = (key: string) =>
    typeof data[key] === 'string' && (data[key] as string).trim() ? (data[key] as string).trim() : null
  const number = text('PelnyNumer')
  if (!number) return null
  return { externalId, number, govStatus: text('KsefStatus'), govId: text('KsefNumer'), url: null }
}

/** Finds an invoice in the list of its issue day: `faktury.json` for invoices, `proformy.json` for proformas. */
async function findInvoice(credentials: Credentials, externalId: string): Promise<RemoteInvoice> {
  const { document, issueDay, id } = readIfirmaExternalId(externalId)
  const list = document === 'proforma' ? '/proformy.json' : '/faktury.json'
  for (let page = 1; page <= LIST_MAX_PAGES; page += 1) {
    const query = `?dataOd=${issueDay}&dataDo=${issueDay}&strona=${page}&iloscNaStronie=${LIST_PAGE_SIZE}`
    const answer = await request(credentials, 'GET', `${list}${query}`)
    const rows = Array.isArray(answer.Wynik) ? (answer.Wynik as unknown[]) : []
    const row = rows.find((candidate) => {
      const data = (candidate ?? {}) as Record<string, unknown>
      return String(data.FakturaId ?? data.ProformaId ?? data.Identyfikator ?? '') === id
    })
    const remote = row ? readIfirmaRow(row, externalId) : null
    if (remote) return remote
    if (rows.length < LIST_PAGE_SIZE) break
  }
  throw new ConnectorError(NAME, 'notFound', 0)
}

/** The ID of a new invoice from the answer: `{"response": {"Kod": 0, "Identyfikator": "1244512"}}`. */
export function readCreatedId(answer: Record<string, unknown>): string {
  const id = answer.Identyfikator
  if ((typeof id === 'string' && /^\d{1,15}$/.test(id)) || (typeof id === 'number' && Number.isSafeInteger(id))) {
    return String(id)
  }
  throw new ConnectorError(NAME, 'unexpected', 200)
}

/** The path of each kind of document: for a correction, its create path; and the one iFirma sends it to KSeF under. */
const KSEF_TYPE: Record<Exclude<IfirmaDocument, 'proforma'>, string> = {
  kraj: '/fakturakraj',
  waluta: '/fakturawaluta',
  korekta: '/fakturakraj/korekta',
}

/**
 * After an invoice or a correction is created: sends it to KSeF if asked, and reads its number and KSeF status back.
 * The document exists either way, so a failed submission is reported as its KSeF status, to send it from iFirma. A
 * document not listed yet keeps `fallbackNumber`, and the owner refreshes the number later.
 */
async function afterCreate(
  credentials: Credentials,
  document: IfirmaDocument,
  issueDay: string,
  id: string,
  sendToKsef: boolean,
  fallbackNumber: string,
): Promise<RemoteInvoice> {
  const externalId = ifirmaExternalId(document, issueDay, id)
  let sendFailed = false
  if (sendToKsef && document !== 'proforma') {
    await request(credentials, 'POST', `${KSEF_TYPE[document]}/ksef/send/${id}.json`, { DataWysylki: null }).catch(
      (error: unknown) => {
        if (!(error instanceof ConnectorError)) throw error
        sendFailed = true
      },
    )
  }
  const remote = await findInvoice(credentials, externalId).catch((error: unknown) => {
    if (error instanceof ConnectorError && error.kind === 'notFound') {
      return { externalId, number: fallbackNumber, govStatus: null, govId: null, url: null }
    }
    throw error
  })
  return sendFailed && !remote.govId ? { ...remote, govStatus: 'error' } : remote
}

export const ifirma: InvoicingConnector = {
  id: 'ifirma',
  name: NAME,
  credentialFields: [
    { id: 'login', secret: false, maxLength: 100 },
    { id: 'invoiceKey', secret: true, maxLength: 200 },
  ],
  kinds: ['vat', 'proforma'],
  taxRates: ['23', '8', '5', '0', 'zw'],
  corrections: true,
  correctionReasonKinds: true,
  sendToKsef: true,
  exemptions: true,
  proformaCurrencies: ['PLN'],
  correctionCurrencies: ['PLN'],

  readCredentials(input) {
    const login = typeof input.login === 'string' ? input.login.trim() : ''
    if (!/^[\x21-\x7e]{1,100}$/.test(login)) throw new CredentialsError('ifirmaLoginRequired')
    const invoiceKey = typeof input.invoiceKey === 'string' ? input.invoiceKey.replace(/\s/g, '').toUpperCase() : ''
    if (!/^[0-9A-F]{8,200}$/.test(invoiceKey) || invoiceKey.length % 2 !== 0) {
      throw new CredentialsError('invalidIfirmaKey')
    }
    return { login, invoiceKey }
  },

  summary(credentials) {
    return { accountLabel: credentials.login, last4: credentials.invoiceKey.slice(-4) }
  },

  missingBuyerFields: missingInvoiceFields,

  async verify(credentials) {
    // The cheapest signed call the invoice key allows: one row of today's invoices.
    const today = new Date().toISOString().slice(0, 10)
    await request(credentials, 'GET', `/faktury.json?dataOd=${today}&dataDo=${today}&iloscNaStronie=1`)
  },

  async createInvoice(credentials, invoice) {
    const document = ifirmaDocument(invoice)
    const rate = document === 'waluta' ? (await nbpRateBefore(invoice.currency, invoice.issueDay)).mid : null
    const answer = await request(credentials, 'POST', CREATE_PATH[document], ifirmaInvoice(invoice, document, rate))
    const id = readCreatedId(answer)
    const sendToKsef = invoice.sendToKsef && document !== 'proforma'
    return afterCreate(credentials, document, invoice.issueDay, id, sendToKsef, invoice.number ?? id)
  },

  async createCorrection(credentials, correction) {
    const corrected = readIfirmaExternalId(correction.externalId)
    if (corrected.document !== 'kraj') throw new ConnectorError(NAME, 'validation', 0, [PLN_CORRECTIONS_ONLY])
    const body = ifirmaCorrection(correction)
    const answer = await request(credentials, 'POST', `${KSEF_TYPE.korekta}/${corrected.id}.json`, body)
    const id = readCreatedId(answer)
    return afterCreate(credentials, 'korekta', correction.issueDay, id, correction.sendToKsef, id)
  },

  async getInvoice(credentials, externalId) {
    return findInvoice(credentials, String(externalId))
  },

  async listExemptions() {
    return [...IFIRMA_EXEMPTIONS]
  },
}
