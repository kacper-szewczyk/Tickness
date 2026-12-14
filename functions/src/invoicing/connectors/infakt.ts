// The inFakt connector (https://docs.infakt.pl, API v3). Only Cloud Functions call it, with the account's API key in
// the X-inFakt-ApiKey header, so the key never reaches a browser. The key needs the `api:invoices:read` and
// `api:invoices:write` scopes. inFakt creates every invoice as a draft; the owner can ask it to send the invoice to
// KSeF at once (`send_to_ksef`). Corrections of VAT invoices are separate documents (`/corrective_invoices`), created
// as drafts in the same way.

import { type ClientBilling, type PersonBillingDetails, missingInvoiceFields } from '../../../../shared/clientBilling'
import { type InvoiceTaxRate, lineGrossMinor } from '../../../../shared/invoicing'
import {
  type ConnectorErrorKind,
  type ConnectorLine,
  type Credentials,
  type ExemptionReason,
  type ExternalId,
  type InvoicingConnector,
  type NewCorrection,
  type NewInvoice,
  type RecordKind,
  type RemoteInvoice,
  ConnectorError,
  CredentialsError,
} from './types'

const NAME = 'inFakt'
const REQUEST_TIMEOUT_MS = 20_000
const PRODUCTION_URL = 'https://api.infakt.pl/v3'

/**
 * The API's base URL. INFAKT_API_URL points the Functions at inFakt's sandbox (`https://api.sandbox-infakt.pl/v3`) or,
 * in the emulator tests, at a local mock.
 */
export function infaktBaseUrl(): string {
  return (process.env.INFAKT_API_URL || PRODUCTION_URL).replace(/\/+$/, '')
}

/** inFakt's country codes are ISO 3166 ones, except Greece, which it writes as in the EU VAT system. */
export function infaktCountry(country: string): string {
  const code = country.trim().toUpperCase()
  return code === 'GR' ? 'EL' : code
}

/** The `client_*` fields of an inFakt invoice for a client's billing details. */
export function infaktClient(
  clientName: string,
  billing: ClientBilling,
  person: PersonBillingDetails | undefined,
): Record<string, string> {
  if (billing.buyerType === 'company') {
    return {
      client_business_activity_kind: 'other_business',
      client_company_name: billing.legalName.trim() || clientName,
      client_tax_code: billing.taxIdKind === 'none' ? '' : billing.taxId,
      client_street: billing.street,
      client_post_code: billing.postcode,
      client_city: billing.city,
      client_country: infaktCountry(billing.country),
    }
  }
  return {
    client_business_activity_kind: 'private_person',
    client_first_name: person?.firstName ?? '',
    client_last_name: person?.lastName ?? '',
    client_street: person?.street ?? '',
    client_post_code: person?.postcode ?? '',
    client_city: person?.city ?? '',
    client_country: infaktCountry(billing.country),
  }
}

/**
 * An inFakt service line. Amounts are in minor units (grosz for PLN). The totals are sent as the preview computes
 * them, so inFakt does not round them differently.
 */
export function infaktService(line: ConnectorLine, tax: InvoiceTaxRate) {
  const grossPrice = lineGrossMinor(line.totalNetMinor, tax)
  return {
    name: line.name,
    tax_symbol: tax,
    unit: 'h',
    quantity: line.quantityHundredths / 100,
    unit_net_price: line.priceNetMinor,
    net_price: line.totalNetMinor,
    tax_price: grossPrice - line.totalNetMinor,
    gross_price: grossPrice,
  }
}

/** The `invoice` object of `POST /invoices.json`. */
export function infaktInvoice(invoice: NewInvoice): Record<string, unknown> {
  return {
    kind: invoice.kind,
    ...(invoice.number === null ? {} : { number: invoice.number, check_duplicate_number: true }),
    invoice_date: invoice.issueDay,
    sale_date: invoice.sellDay,
    currency: invoice.currency,
    // Required for foreign clients and reverse charge, ignored for a domestic sale: Tickness invoices hours of work.
    sale_type: 'service',
    ...(invoice.taxRate === 'zw' && invoice.exemptionId ? { vat_exemption_reason: Number(invoice.exemptionId) } : {}),
    ...infaktClient(invoice.buyer.clientName, invoice.buyer.billing, invoice.buyer.person),
    services: invoice.lines.map((line) => infaktService(line, invoice.taxRate)),
  }
}

/** What a correction needs of the corrected invoice, as inFakt stored it. */
export type InfaktCorrected = {
  uuid: string
  number: string
  invoiceDate: string
  clientId: number | null
  exemptionReason: number | null
}

/** Reads the corrected invoice from `GET /invoices/{id}.json`. */
export function readCorrected(value: unknown): InfaktCorrected {
  const data = (value ?? {}) as Record<string, unknown>
  const { uuid, number, invoice_date: invoiceDate, client_id: clientId, vat_exemption_reason: reason } = data
  if (typeof uuid !== 'string' || typeof number !== 'string' || typeof invoiceDate !== 'string') {
    throw new ConnectorError(NAME, 'unexpected', 200)
  }
  return {
    uuid,
    number,
    invoiceDate,
    clientId: typeof clientId === 'number' ? clientId : null,
    exemptionReason: typeof reason === 'number' ? reason : null,
  }
}

/**
 * The `corrective_invoice` object of `POST /corrective_invoices.json`. Each changed line goes in twice with a shared
 * `group`: as on the corrected invoice (`correction: false`) and as corrected (`correction: true`). The buyer is the
 * corrected invoice's client, by `client_id`, so inFakt copies it as it stored it even if the client's billing details
 * changed since. The owner's reason in their own words goes in `notes`, which inFakt prints on the correction.
 */
export function infaktCorrection(correction: NewCorrection, corrected: InfaktCorrected): Record<string, unknown> {
  return {
    corrected_invoice_uuid: corrected.uuid,
    corrected_invoice_number: corrected.number,
    corrected_invoice_date: corrected.invoiceDate,
    correction_reason: correction.reasonKind ?? 'mistake',
    notes: correction.reason,
    invoice_date: correction.issueDay,
    currency: correction.currency,
    sale_type: 'service',
    ...(corrected.clientId === null ? {} : { client_id: corrected.clientId }),
    ...(correction.taxRate === 'zw' && corrected.exemptionReason !== null
      ? { vat_exemption_reason: corrected.exemptionReason }
      : {}),
    services: correction.lines.flatMap(({ before, after }, index) => [
      { ...infaktService(before, correction.taxRate), group: index + 1, correction: false },
      { ...infaktService(after, correction.taxRate), group: index + 1, correction: true },
    ]),
  }
}

/**
 * Flattens an error body into messages. `error` is a text, a list of texts or texts by field, and a 422 adds `errors`
 * by field: `{"error": "Nieprawidłowe parametry…", "errors": {"client_tax_code": ["…"]}}`.
 */
export function infaktMessages(body: unknown): string[] {
  if (!body || typeof body !== 'object') return []
  const texts = (value: unknown): string[] =>
    (Array.isArray(value) ? value : [value]).filter((text): text is string => typeof text === 'string')
  const byField = (value: unknown): string[] =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.entries(value as Record<string, unknown>).flatMap(([field, list]) =>
          texts(list).map((text) => `${field}: ${text}`),
        )
      : texts(value)
  const { error, errors } = body as { error?: unknown; errors?: unknown }
  return [...byField(error), ...byField(errors)]
}

/**
 * Maps an HTTP status to an error kind. A 402 (the plan has no API or its document limit is reached) and a 423 (the
 * account's email or identity is not verified) are things the owner fixes in inFakt, so their message is passed on as
 * a validation error.
 */
function errorKind(status: number): ConnectorErrorKind {
  if (status === 401 || status === 403) return 'unauthorized'
  if (status === 404) return 'notFound'
  if (status === 402 || status === 422 || status === 423) return 'validation'
  if (status === 429 || status >= 500) return 'unavailable'
  return 'unexpected'
}

async function request(apiKey: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(`${infaktBaseUrl()}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        'X-inFakt-ApiKey': apiKey,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch {
    throw new ConnectorError(NAME, 'unavailable', 0)
  }
  const text = await response.text()
  let parsed: unknown = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = null
  }
  if (!response.ok) throw new ConnectorError(NAME, errorKind(response.status), response.status, infaktMessages(parsed))
  return parsed
}

/** What Tickness keeps of an inFakt invoice. inFakt has no link to an invoice that would not use the print quota. */
export function readInfaktInvoice(value: unknown): RemoteInvoice {
  if (!value || typeof value !== 'object') throw new ConnectorError(NAME, 'unexpected', 200)
  const data = value as Record<string, unknown>
  if (typeof data.id !== 'number') throw new ConnectorError(NAME, 'unexpected', 200)
  const text = (source: Record<string, unknown>, key: string) =>
    typeof source[key] === 'string' && source[key] ? (source[key] as string) : null
  const ksef = data.ksef_data && typeof data.ksef_data === 'object' ? (data.ksef_data as Record<string, unknown>) : {}
  return {
    externalId: data.id,
    number: text(data, 'number') ?? String(data.id),
    govStatus: text(ksef, 'status'),
    govId: text(data, 'ksef_number') ?? text(ksef, 'ksef_number'),
    url: null,
  }
}

/** The reasons for a VAT exemption chosen in the account's settings, from `GET /vat_exemptions/selected.json`. */
export function readExemptions(value: unknown): ExemptionReason[] {
  const entities = (value as { entities?: unknown } | null)?.entities
  if (!Array.isArray(entities)) throw new ConnectorError(NAME, 'unexpected', 200)
  return entities.flatMap((entity: unknown) => {
    const data = (entity ?? {}) as Record<string, unknown>
    if (typeof data.id !== 'number') return []
    const rule = typeof data.legal_basis_rule === 'string' ? data.legal_basis_rule.trim() : ''
    const description = typeof data.description === 'string' ? data.description.trim() : ''
    const label = [rule, description].filter(Boolean).join(': ') || String(data.id)
    return [{ id: String(data.id), label }]
  })
}

/** inFakt's numeric ID of an invoice. Anything else is refused before it can reach a URL. */
function infaktId(externalId: ExternalId): number {
  const id = Number(externalId)
  if (!Number.isSafeInteger(id)) throw new ConnectorError(NAME, 'notFound', 0)
  return id
}

export const infakt: InvoicingConnector = {
  id: 'infakt',
  name: NAME,
  credentialFields: [{ id: 'apiKey', secret: true, maxLength: 200 }],
  kinds: ['vat', 'proforma'],
  taxRates: ['23', '8', '5', '0', 'zw', 'np'],
  corrections: true,
  correctionReasonKinds: true,
  sendToKsef: true,
  exemptions: true,
  proformaCurrencies: null,
  correctionCurrencies: null,

  readCredentials(input) {
    const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : ''
    if (!/^[\x21-\x7e]{8,200}$/.test(apiKey)) throw new CredentialsError('invalidApiToken')
    return { apiKey }
  },

  summary(credentials) {
    return { accountLabel: new URL(infaktBaseUrl()).host, last4: credentials.apiKey.slice(-4) }
  },

  missingBuyerFields: missingInvoiceFields,

  async verify(credentials) {
    // The cheapest call the key's invoice scopes allow: one invoice from the list.
    const result = await request(credentials.apiKey, 'GET', '/invoices.json?limit=1&fields=id')
    if (!result || typeof result !== 'object') throw new ConnectorError(NAME, 'unexpected', 200)
  },

  async createInvoice(credentials, invoice) {
    // A failed KSeF submission does not fail the request: inFakt reports it in `ksef_data`, which becomes govStatus.
    const query = invoice.sendToKsef ? '?send_to_ksef=true' : ''
    const created = await request(credentials.apiKey, 'POST', `/invoices.json${query}`, {
      invoice: infaktInvoice(invoice),
    })
    return readInfaktInvoice(created)
  },

  async getInvoice(credentials: Credentials, externalId: ExternalId, kind: RecordKind) {
    // inFakt answers 404 for a correction under /invoices.
    const collection = kind === 'correction' ? 'corrective_invoices' : 'invoices'
    return readInfaktInvoice(await request(credentials.apiKey, 'GET', `/${collection}/${infaktId(externalId)}.json`))
  },

  async createCorrection(credentials, correction) {
    const corrected = readCorrected(
      await request(credentials.apiKey, 'GET', `/invoices/${infaktId(correction.externalId)}.json`),
    )
    const query = correction.sendToKsef ? '?send_to_ksef=true' : ''
    const created = await request(credentials.apiKey, 'POST', `/corrective_invoices.json${query}`, {
      corrective_invoice: infaktCorrection(correction, corrected),
    })
    return readInfaktInvoice(created)
  },

  async listExemptions(credentials) {
    return readExemptions(await request(credentials.apiKey, 'GET', '/vat_exemptions/selected.json?limit=100'))
  },
}
