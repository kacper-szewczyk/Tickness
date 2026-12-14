// The Fakturownia connector (https://github.com/fakturownia/API). Only Cloud Functions call it, with the account's API
// token as a Bearer token, so the token never reaches a browser and CORS does not apply.

import {
  type ClientBilling,
  type PersonBillingDetails,
  type TaxIdKind,
  missingInvoiceFields,
} from '../../../../shared/clientBilling'
import {
  INVOICE_TAX_RATES,
  type InvoiceTaxRate,
  lineGrossMinor,
  minorText,
  quantityText,
} from '../../../../shared/invoicing'
import {
  type ConnectorErrorKind,
  type ConnectorLine,
  type Credentials,
  type ExternalId,
  type InvoicingConnector,
  type RemoteInvoice,
  ConnectorError,
  CredentialsError,
} from './types'

const NAME = 'Fakturownia'
const REQUEST_TIMEOUT_MS = 20_000

/** A connected account: the subdomain of `SUBDOMAIN.fakturownia.pl` and its API token. */
type FakturowniaAccount = { subdomain: string; apiToken: string }

/**
 * A Fakturownia account prefix: the `SUBDOMAIN` of `SUBDOMAIN.fakturownia.pl`. Lower-case letters, digits and inner
 * dashes only, so it can never change the host the Functions call.
 */
export function normalizeSubdomain(value: string): string | null {
  let subdomain = value.trim().toLowerCase()
  subdomain = subdomain.replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  subdomain = subdomain.replace(/\.fakturownia\.pl$/, '')
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(subdomain) ? subdomain : null
}

/**
 * The account's base URL. FAKTUROWNIA_URL_TEMPLATE replaces `{subdomain}` and is only meant for the emulator tests,
 * which point it at a local mock; the subdomain is validated by `normalizeSubdomain`, so it cannot change the host.
 */
export function fakturowniaBaseUrl(subdomain: string): string {
  const template = process.env.FAKTUROWNIA_URL_TEMPLATE || 'https://{subdomain}.fakturownia.pl'
  return template.replace('{subdomain}', subdomain)
}

/** Fakturownia's `buyer_tax_no_kind`: empty for a Polish NIP, `nip_ue` for an EU VAT number. */
export function fakturowniaTaxNoKind(kind: TaxIdKind): '' | 'nip_ue' | 'other' | 'empty' {
  switch (kind) {
    case 'nip':
      return ''
    case 'euVat':
      return 'nip_ue'
    case 'other':
      return 'other'
    case 'none':
      return 'empty'
  }
}

export type FakturowniaBuyer = Record<string, string | boolean>

/** The `buyer_*` fields of a Fakturownia invoice for a client's billing details. */
export function fakturowniaBuyer(
  clientName: string,
  billing: ClientBilling,
  person: PersonBillingDetails | undefined,
): FakturowniaBuyer {
  if (billing.buyerType === 'company') {
    return {
      buyer_company: true,
      buyer_name: billing.legalName.trim() || clientName,
      buyer_tax_no: billing.taxIdKind === 'none' ? '' : billing.taxId,
      buyer_tax_no_kind: fakturowniaTaxNoKind(billing.taxIdKind),
      buyer_street: billing.street,
      buyer_post_code: billing.postcode,
      buyer_city: billing.city,
      buyer_country: billing.country,
      buyer_email: billing.email,
    }
  }
  const firstName = person?.firstName ?? ''
  const lastName = person?.lastName ?? ''
  return {
    buyer_company: false,
    buyer_name: `${firstName} ${lastName}`.trim() || clientName,
    buyer_first_name: firstName,
    buyer_last_name: lastName,
    buyer_tax_no_kind: 'empty',
    buyer_street: person?.street ?? '',
    buyer_post_code: person?.postcode ?? '',
    buyer_city: person?.city ?? '',
    buyer_country: billing.country,
    buyer_email: person?.email ?? '',
  }
}

/**
 * A Fakturownia position. Fakturownia requires the gross total and derives the rest from it, so the totals are sent
 * as the preview computes them: the net total, and the gross total that rounds back to it.
 */
export function fakturowniaPosition(
  line: ConnectorLine,
  tax: InvoiceTaxRate,
  totalGrossMinor = lineGrossMinor(line.totalNetMinor, tax),
) {
  return {
    name: line.name,
    quantity: quantityText(line.quantityHundredths),
    quantity_unit: 'h',
    price_net: minorText(line.priceNetMinor),
    total_price_net: minorText(line.totalNetMinor),
    total_price_gross: minorText(totalGrossMinor),
    tax,
  }
}

/** Flattens a 422 body (`{"code": "error", "message": {"field": ["text"]}}`, or a plain string) into messages. */
export function validationMessages(body: unknown): string[] {
  if (!body || typeof body !== 'object') return []
  const message = (body as { message?: unknown }).message
  if (typeof message === 'string') return [message]
  if (!message || typeof message !== 'object') return []
  return Object.entries(message as Record<string, unknown>).flatMap(([field, value]) => {
    const texts = Array.isArray(value) ? value : [value]
    return texts.filter((text): text is string => typeof text === 'string').map((text) => `${field}: ${text}`)
  })
}

function errorKind(status: number): ConnectorErrorKind {
  if (status === 401 || status === 403) return 'unauthorized'
  if (status === 404) return 'notFound'
  if (status === 422) return 'validation'
  if (status === 429 || status >= 500) return 'unavailable'
  return 'unexpected'
}

async function request(
  account: FakturowniaAccount,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(`${fakturowniaBaseUrl(account.subdomain)}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${account.apiToken}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch {
    // An unknown subdomain fails DNS; a timeout or network error also lands here.
    throw new ConnectorError(NAME, 'unavailable', 0)
  }
  const text = await response.text()
  let parsed: unknown = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = null
  }
  // Some endpoints answer 200 with `{"status": "error"}`; treat that as a validation error.
  const failedOk = parsed !== null && typeof parsed === 'object' && (parsed as { code?: unknown }).code === 'error'
  if (!response.ok || failedOk) {
    const kind = response.ok ? 'validation' : errorKind(response.status)
    const messages = validationMessages(parsed)
    const noSeller = kind === 'validation' && messages.some((message) => message.startsWith('seller_name:'))
    throw new ConnectorError(NAME, noSeller ? 'noSeller' : kind, response.status, messages)
  }
  return parsed
}

/** The fields Tickness keeps from a Fakturownia invoice. */
export type FakturowniaInvoice = {
  id: number
  number: string
  token: string | null
  govStatus: string | null
  govId: string | null
  /** The invoice's Fakturownia client and `buyer_*` fields, which a correction of it repeats. */
  clientId: number | null
  buyer: Record<string, string | boolean>
}

export function readFakturowniaInvoice(value: unknown): FakturowniaInvoice {
  if (!value || typeof value !== 'object') throw new ConnectorError(NAME, 'unexpected', 200)
  const data = value as Record<string, unknown>
  if (typeof data.id !== 'number') throw new ConnectorError(NAME, 'unexpected', 200)
  const text = (key: string) => (typeof data[key] === 'string' && data[key] ? (data[key] as string) : null)
  return {
    id: data.id,
    number: text('number') ?? String(data.id),
    token: text('token'),
    govStatus: text('gov_status'),
    govId: text('gov_id'),
    clientId: typeof data.client_id === 'number' ? data.client_id : null,
    buyer: Object.fromEntries(
      Object.entries(data).filter(
        (entry): entry is [string, string | boolean] =>
          entry[0].startsWith('buyer_') && (typeof entry[1] === 'string' || typeof entry[1] === 'boolean'),
      ),
    ),
  }
}

/** The public link to an invoice, from its share token. */
export function fakturowniaInvoiceUrl(subdomain: string, token: string): string {
  return `https://${subdomain}.fakturownia.pl/invoice/${encodeURIComponent(token)}`
}

function accountOf(credentials: Credentials): FakturowniaAccount {
  return { subdomain: credentials.subdomain, apiToken: credentials.apiToken }
}

function remote(credentials: Credentials, invoice: FakturowniaInvoice): RemoteInvoice {
  return {
    externalId: invoice.id,
    number: invoice.number,
    govStatus: invoice.govStatus,
    govId: invoice.govId,
    url: invoice.token ? fakturowniaInvoiceUrl(credentials.subdomain, invoice.token) : null,
  }
}

async function getInvoice(credentials: Credentials, externalId: ExternalId): Promise<FakturowniaInvoice> {
  const id = Number(externalId)
  if (!Number.isSafeInteger(id)) throw new ConnectorError(NAME, 'notFound', 0)
  return readFakturowniaInvoice(await request(accountOf(credentials), 'GET', `/invoices/${id}.json`))
}

async function postInvoice(credentials: Credentials, invoice: Record<string, unknown>): Promise<FakturowniaInvoice> {
  return readFakturowniaInvoice(await request(accountOf(credentials), 'POST', '/invoices.json', { invoice }))
}

export const fakturownia: InvoicingConnector = {
  id: 'fakturownia',
  name: NAME,
  credentialFields: [
    { id: 'subdomain', secret: false, maxLength: 200 },
    { id: 'apiToken', secret: true, maxLength: 200 },
  ],
  kinds: ['vat', 'proforma'],
  taxRates: INVOICE_TAX_RATES,
  corrections: true,
  correctionReasonKinds: false,
  // Fakturownia sends invoices to KSeF by its own account settings, and takes the exemption reason from them too.
  sendToKsef: false,
  exemptions: false,
  proformaCurrencies: null,
  correctionCurrencies: null,

  readCredentials(input) {
    const subdomain = normalizeSubdomain(typeof input.subdomain === 'string' ? input.subdomain : '')
    if (!subdomain) throw new CredentialsError('fakturowniaAddressRequired')
    const apiToken = typeof input.apiToken === 'string' ? input.apiToken.trim() : ''
    if (!/^[\x21-\x7e]{8,200}$/.test(apiToken)) throw new CredentialsError('invalidApiToken')
    return { subdomain, apiToken }
  },

  summary(credentials) {
    return { accountLabel: `${credentials.subdomain}.fakturownia.pl`, last4: credentials.apiToken.slice(-4) }
  },

  // Fakturownia's KSeF rules, which the generic check follows.
  missingBuyerFields: missingInvoiceFields,

  async verify(credentials) {
    // The cheapest authenticated call: one invoice from the list.
    const result = await request(accountOf(credentials), 'GET', '/invoices.json?page=1&per_page=1')
    if (!Array.isArray(result)) throw new ConnectorError(NAME, 'unexpected', 200)
  },

  async createInvoice(credentials, invoice) {
    const created = await postInvoice(credentials, {
      kind: invoice.kind,
      number: invoice.number,
      issue_date: invoice.issueDay,
      sell_date: invoice.sellDay,
      currency: invoice.currency,
      ...fakturowniaBuyer(invoice.buyer.clientName, invoice.buyer.billing, invoice.buyer.person),
      positions: invoice.lines.map((line) => fakturowniaPosition(line, invoice.taxRate)),
    })
    return remote(credentials, created)
  },

  async getInvoice(credentials, externalId) {
    return remote(credentials, await getInvoice(credentials, externalId))
  },

  async createCorrection(credentials, correction) {
    const tax = correction.taxRate
    const positions = correction.lines.map(({ before, after }) => {
      // The difference position is after minus before, so its totals match the two attributes exactly.
      const difference = {
        ...after,
        quantityHundredths: after.quantityHundredths - before.quantityHundredths,
        totalNetMinor: after.totalNetMinor - before.totalNetMinor,
      }
      const grossDifference = lineGrossMinor(after.totalNetMinor, tax) - lineGrossMinor(before.totalNetMinor, tax)
      return {
        ...fakturowniaPosition(difference, tax, grossDifference),
        kind: 'correction',
        correction_before_attributes: { ...fakturowniaPosition(before, tax), kind: 'correction_before' },
        correction_after_attributes: { ...fakturowniaPosition(after, tax), kind: 'correction_after' },
      }
    })
    // Fakturownia needs the buyer on a correction too. It repeats the corrected invoice's buyer as Fakturownia stored
    // it, which stays right even if the client's billing details changed since.
    const original = await getInvoice(credentials, correction.externalId)
    const created = await postInvoice(credentials, {
      ...original.buyer,
      ...(original.clientId === null ? {} : { client_id: original.clientId }),
      kind: 'correction',
      invoice_id: original.id,
      from_invoice_id: original.id,
      correction_reason: correction.reason,
      issue_date: correction.issueDay,
      currency: correction.currency,
      positions,
    })
    return remote(credentials, created)
  },
}
