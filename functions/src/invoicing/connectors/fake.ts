// A fake invoicing tool for the emulator tests: it calls the small JSON API that functions/test/invoicing-connectors.
// test.mjs serves at FAKE_INVOICING_URL, so the tests exercise the connector interface without a second real tool.
// ./index.ts registers it only in the Functions emulator with FAKE_INVOICING_URL set.

import { INVOICE_TAX_RATES } from '../../../../shared/invoicing'
import { missingInvoiceFields } from '../../../../shared/clientBilling'
import {
  type ExemptionReason,
  type InvoicingConnector,
  type RemoteInvoice,
  ConnectorError,
  CredentialsError,
} from './types'

const NAME = 'Test invoicing'

async function request(apiKey: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(`${process.env.FAKE_INVOICING_URL}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Api-Key': apiKey },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5_000),
    })
  } catch {
    throw new ConnectorError(NAME, 'unavailable', 0)
  }
  const parsed = (await response.json().catch(() => null)) as { messages?: unknown } | null
  if (!response.ok) {
    const kind = response.status === 401 ? 'unauthorized' : response.status === 422 ? 'validation' : 'unexpected'
    const messages = Array.isArray(parsed?.messages) ? parsed.messages.filter((m) => typeof m === 'string') : []
    throw new ConnectorError(NAME, kind, response.status, messages)
  }
  return parsed
}

function remote(value: unknown): RemoteInvoice {
  const data = (value ?? {}) as Record<string, unknown>
  if (typeof data.id !== 'string' || typeof data.number !== 'string') throw new ConnectorError(NAME, 'unexpected', 200)
  return {
    externalId: data.id,
    number: data.number,
    govStatus: typeof data.ksefStatus === 'string' ? data.ksefStatus : null,
    govId: typeof data.ksefNumber === 'string' ? data.ksefNumber : null,
    url: null,
  }
}

export const fake: InvoicingConnector = {
  id: 'fake',
  name: NAME,
  credentialFields: [{ id: 'apiKey', secret: true, maxLength: 100 }],
  kinds: ['vat', 'proforma'],
  taxRates: INVOICE_TAX_RATES,
  corrections: true,
  correctionReasonKinds: true,
  sendToKsef: true,
  exemptions: true,
  proformaCurrencies: null,
  correctionCurrencies: null,

  readCredentials(input) {
    const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : ''
    if (!/^[\x21-\x7e]{8,100}$/.test(apiKey)) throw new CredentialsError('invalidApiToken')
    return { apiKey }
  },

  summary(credentials) {
    return { accountLabel: NAME, last4: credentials.apiKey.slice(-4) }
  },

  missingBuyerFields: missingInvoiceFields,

  async verify(credentials) {
    await request(credentials.apiKey, 'GET', '/account')
  },

  async createInvoice(credentials, invoice) {
    return remote(await request(credentials.apiKey, 'POST', '/invoices', invoice))
  },

  async getInvoice(credentials, externalId) {
    return remote(await request(credentials.apiKey, 'GET', `/invoices/${encodeURIComponent(String(externalId))}`))
  },

  async createCorrection(credentials, correction) {
    return remote(await request(credentials.apiKey, 'POST', '/corrections', correction))
  },

  async listExemptions(credentials) {
    const result = await request(credentials.apiKey, 'GET', '/exemptions')
    if (!Array.isArray(result)) throw new ConnectorError(NAME, 'unexpected', 200)
    return result.filter(
      (item): item is ExemptionReason => typeof item?.id === 'string' && typeof item?.label === 'string',
    )
  },
}
