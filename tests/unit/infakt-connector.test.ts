// The inFakt connector's mapping of Tickness invoices and credentials to inFakt's API v3, against a mocked fetch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  infakt,
  infaktClient,
  infaktCorrection,
  infaktCountry,
  infaktInvoice,
  infaktMessages,
  infaktService,
  readCorrected,
  readExemptions,
  readInfaktInvoice,
} from '../../functions/src/invoicing/connectors/infakt'
import {
  ConnectorError,
  CredentialsError,
  type NewCorrection,
  type NewInvoice,
} from '../../functions/src/invoicing/connectors/types'

const company = {
  buyerType: 'company' as const,
  legalName: '',
  taxIdKind: 'nip' as const,
  taxId: '5252445767',
  street: 'Prosta 1',
  postcode: '00-001',
  city: 'Warszawa',
  country: 'PL',
  email: 'billing@acme.test',
  currency: '',
}

const line = { name: 'Development', quantityHundredths: 1050, priceNetMinor: 15000, totalNetMinor: 157500 }

const invoice: NewInvoice = {
  kind: 'vat',
  number: null,
  issueDay: '2026-12-11',
  sellDay: '2026-11-30',
  currency: 'PLN',
  taxRate: '23',
  exemptionId: null,
  exemptionText: null,
  sendToKsef: false,
  buyer: { clientName: 'Acme', billing: company, person: undefined },
  lines: [line],
}

const correction: NewCorrection = {
  externalId: 999,
  reason: 'Change in hours worked',
  reasonKind: 'mistake',
  issueDay: '2026-12-15',
  currency: 'PLN',
  taxRate: '23',
  sendToKsef: false,
  lines: [{ before: line, after: { ...line, quantityHundredths: 950, totalNetMinor: 142500 } }],
  allLines: [{ ...line, quantityHundredths: 950, totalNetMinor: 142500 }],
  exemptionId: null,
  exemptionText: null,
}

const corrected = {
  uuid: '9bdc76fd-7a02-42ec-a4a3-42bc867b9a9f',
  number: '1/12/2026',
  invoiceDate: '2026-12-11',
  clientId: 1003,
  exemptionReason: null,
}

describe('infaktClient', () => {
  it('maps a company with a NIP, falling back to the client name', () => {
    expect(infaktClient('Acme', company, undefined)).toEqual({
      client_business_activity_kind: 'other_business',
      client_company_name: 'Acme',
      client_tax_code: '5252445767',
      client_street: 'Prosta 1',
      client_post_code: '00-001',
      client_city: 'Warszawa',
      client_country: 'PL',
    })
  })

  it('leaves the tax code empty for a company without one and maps Greece to EL', () => {
    expect(
      infaktClient('Acme', { ...company, legalName: 'Acme AE', taxIdKind: 'none', country: 'gr' }, undefined),
    ).toMatchObject({ client_company_name: 'Acme AE', client_tax_code: '', client_country: 'EL' })
    expect(infaktCountry(' de ')).toBe('DE')
  })

  it('maps a private person', () => {
    expect(
      infaktClient(
        'Jan',
        { buyerType: 'person', country: 'PL', currency: '' },
        { firstName: 'Jan', lastName: 'Kowalski', street: 'Długa 2', postcode: '00-002', city: 'Kraków', email: '' },
      ),
    ).toEqual({
      client_business_activity_kind: 'private_person',
      client_first_name: 'Jan',
      client_last_name: 'Kowalski',
      client_street: 'Długa 2',
      client_post_code: '00-002',
      client_city: 'Kraków',
      client_country: 'PL',
    })
  })
})

describe('infaktService', () => {
  it('sends hours and minor-unit amounts with the totals the preview computes', () => {
    expect(infaktService(line, '23')).toEqual({
      name: 'Development',
      tax_symbol: '23',
      unit: 'h',
      quantity: 10.5,
      unit_net_price: 15000,
      net_price: 157500,
      tax_price: 36225,
      gross_price: 193725,
    })
    expect(infaktService(line, 'zw')).toMatchObject({ tax_symbol: 'zw', tax_price: 0, gross_price: 157500 })
  })
})

describe('infaktInvoice', () => {
  it('lets inFakt number the invoice when the owner chose no number', () => {
    const body = infaktInvoice(invoice)
    expect(body).toMatchObject({
      kind: 'vat',
      invoice_date: '2026-12-11',
      sale_date: '2026-11-30',
      currency: 'PLN',
      sale_type: 'service',
      client_tax_code: '5252445767',
    })
    expect(body).not.toHaveProperty('number')
    expect(body).not.toHaveProperty('check_duplicate_number')
    expect(body).not.toHaveProperty('vat_exemption_reason')
  })

  it("sends the owner's number with the duplicate check, and the exemption reason for zw only", () => {
    expect(infaktInvoice({ ...invoice, kind: 'proforma', number: 'FV 7/12/2026' })).toMatchObject({
      kind: 'proforma',
      number: 'FV 7/12/2026',
      check_duplicate_number: true,
    })
    expect(infaktInvoice({ ...invoice, taxRate: 'zw', exemptionId: '12' })).toMatchObject({ vat_exemption_reason: 12 })
    expect(infaktInvoice({ ...invoice, exemptionId: '12' })).not.toHaveProperty('vat_exemption_reason')
  })
})

describe('infaktCorrection', () => {
  it('sends each changed line before and after in one group, the reason kind and the reason as notes', () => {
    const body = infaktCorrection(correction, corrected)
    expect(body).toEqual({
      corrected_invoice_uuid: corrected.uuid,
      corrected_invoice_number: '1/12/2026',
      corrected_invoice_date: '2026-12-11',
      correction_reason: 'mistake',
      notes: 'Change in hours worked',
      invoice_date: '2026-12-15',
      currency: 'PLN',
      sale_type: 'service',
      client_id: 1003,
      services: [
        { ...infaktService(line, '23'), group: 1, correction: false },
        {
          ...infaktService({ ...line, quantityHundredths: 950, totalNetMinor: 142500 }, '23'),
          group: 1,
          correction: true,
        },
      ],
    })
    const [before, after] = body.services as { gross_price: number; quantity: number }[]
    // The correction's totals are the difference Tickness shows: one hour less at 150.00 net, 23% VAT.
    expect([before.quantity, after.quantity]).toEqual([10.5, 9.5])
    expect(after.gross_price - before.gross_price).toBe(-18450)
  })

  it('numbers the groups per line, keeps the exemption reason at zw and leaves out a missing client', () => {
    const body = infaktCorrection(
      {
        ...correction,
        reasonKind: 'other',
        taxRate: 'zw',
        lines: [correction.lines[0], { before: { ...line, name: 'Design' }, after: { ...line, name: 'Design' } }],
      },
      { ...corrected, clientId: null, exemptionReason: 3 },
    )
    expect(body).toMatchObject({ correction_reason: 'other', vat_exemption_reason: 3 })
    expect(body).not.toHaveProperty('client_id')
    expect((body.services as { group: number }[]).map((service) => service.group)).toEqual([1, 1, 2, 2])
    expect(infaktCorrection(correction, { ...corrected, exemptionReason: 3 })).not.toHaveProperty(
      'vat_exemption_reason',
    )
  })
})

describe('readCorrected', () => {
  it('reads what a correction needs of the corrected invoice', () => {
    expect(
      readCorrected({
        id: 999,
        uuid: corrected.uuid,
        number: '1/12/2026',
        invoice_date: '2026-12-11',
        client_id: 1003,
        vat_exemption_reason: null,
      }),
    ).toEqual(corrected)
    expect(() => readCorrected({ id: 999, number: '1/12/2026' })).toThrow(ConnectorError)
  })
})

describe('infaktMessages', () => {
  it('flattens texts, lists and texts by field', () => {
    expect(
      infaktMessages({
        error: 'Nieprawidłowe parametry.',
        errors: { client_tax_code: ['Nieprawidłowy NIP.'], number: 'Numer jest zajęty.' },
      }),
    ).toEqual(['Nieprawidłowe parametry.', 'client_tax_code: Nieprawidłowy NIP.', 'number: Numer jest zajęty.'])
    expect(infaktMessages({ error: ['a', 'b', 3] })).toEqual(['a', 'b'])
    expect(infaktMessages('text')).toEqual([])
  })
})

describe('readInfaktInvoice', () => {
  it('reads the number and the KSeF status and number', () => {
    expect(
      readInfaktInvoice({
        id: 999,
        number: '1/12/2026',
        ksef_number: '5252445767-20261211-ABCDEF-01',
        ksef_data: { status: 'success' },
      }),
    ).toEqual({
      externalId: 999,
      number: '1/12/2026',
      govStatus: 'success',
      govId: '5252445767-20261211-ABCDEF-01',
      url: null,
    })
    expect(readInfaktInvoice({ id: 5, number: '', ksef_data: null })).toMatchObject({
      number: '5',
      govStatus: null,
      govId: null,
    })
    // A failed submission is reported in ksef_data instead of failing the request.
    expect(readInfaktInvoice({ id: 5, number: '2', ksef_data: { status: 'error' } }).govStatus).toBe('error')
    expect(() => readInfaktInvoice({ number: '1' })).toThrow(ConnectorError)
  })
})

describe('readExemptions', () => {
  it('labels each reason with its legal basis', () => {
    expect(
      readExemptions({
        entities: [
          { id: 1, description: 'zwolnienie podmiotowe', legal_basis_rule: 'art. 113 ust. 1 i 9' },
          { id: 2, description: '', legal_basis_rule: '' },
          { id: 'x' },
        ],
      }),
    ).toEqual([
      { id: '1', label: 'art. 113 ust. 1 i 9: zwolnienie podmiotowe' },
      { id: '2', label: '2' },
    ])
    expect(() => readExemptions([])).toThrow(ConnectorError)
  })
})

describe('infakt connector', () => {
  const fetchMock = vi.fn()
  const reply = (status: number, body: unknown) =>
    new Response(body === undefined ? '' : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('reads a trimmed API key and refuses a short one', () => {
    expect(infakt.readCredentials({ apiKey: '  abcdef0123456789  ' })).toEqual({ apiKey: 'abcdef0123456789' })
    expect(() => infakt.readCredentials({ apiKey: 'short' })).toThrow(CredentialsError)
    expect(() => infakt.readCredentials({})).toThrow(CredentialsError)
  })

  it('labels the account with the API host, so the sandbox shows as such', () => {
    expect(infakt.summary({ apiKey: 'abcdef0123456789' })).toEqual({ accountLabel: 'api.infakt.pl', last4: '6789' })
    vi.stubEnv('INFAKT_API_URL', 'https://api.sandbox-infakt.pl/v3/')
    expect(infakt.summary({ apiKey: 'abcdef0123456789' }).accountLabel).toBe('api.sandbox-infakt.pl')
  })

  it('verifies the key with the API key header', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { metainfo: {}, entities: [] }))
    await infakt.verify({ apiKey: 'abcdef0123456789' })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.infakt.pl/v3/invoices.json?limit=1&fields=id')
    expect(init.headers['X-inFakt-ApiKey']).toBe('abcdef0123456789')
  })

  it('maps a rejected key, a validation error, a locked account and the rate limit', async () => {
    const failure = async (status: number, body?: unknown) => {
      fetchMock.mockResolvedValueOnce(reply(status, body))
      return infakt.verify({ apiKey: 'abcdef0123456789' }).catch((error: unknown) => error as ConnectorError)
    }
    expect(await failure(401, { error: 'Nieprawidłowy klucz.' })).toMatchObject({ kind: 'unauthorized' })
    expect(await failure(422, { error: 'Błąd', errors: { number: ['Zajęty'] } })).toMatchObject({
      kind: 'validation',
      messages: ['Błąd', 'number: Zajęty'],
    })
    expect(await failure(423, { error: 'Zweryfikuj swoją tożsamość.' })).toMatchObject({
      kind: 'validation',
      messages: ['Zweryfikuj swoją tożsamość.'],
    })
    expect(await failure(402, { error: 'Limit dokumentów.' })).toMatchObject({ kind: 'validation' })
    expect(await failure(429, { error: 'API rate limit exceeded.' })).toMatchObject({ kind: 'unavailable' })
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'))
    expect(await infakt.verify({ apiKey: 'abcdef0123456789' }).catch((error: unknown) => error)).toMatchObject({
      kind: 'unavailable',
      status: 0,
    })
  })

  it('creates a draft, or sends it to KSeF when the owner asks', async () => {
    fetchMock.mockImplementation(async () =>
      reply(201, { id: 999, number: '1/12/2026', ksef_number: null, ksef_data: null }),
    )
    await expect(infakt.createInvoice({ apiKey: 'abcdef0123456789' }, invoice)).resolves.toEqual({
      externalId: 999,
      number: '1/12/2026',
      govStatus: null,
      govId: null,
      url: null,
    })
    const [draftUrl, draftInit] = fetchMock.mock.calls[0]
    expect(draftUrl).toBe('https://api.infakt.pl/v3/invoices.json')
    expect(draftInit.method).toBe('POST')
    expect(JSON.parse(draftInit.body).invoice.services).toHaveLength(1)

    await infakt.createInvoice({ apiKey: 'abcdef0123456789' }, { ...invoice, sendToKsef: true })
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.infakt.pl/v3/invoices.json?send_to_ksef=true')
  })

  it('reads an invoice back and refuses an ID that is not a number', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { id: 999, number: '1/12/2026', ksef_data: { status: 'pending' } }))
    await expect(infakt.getInvoice({ apiKey: 'abcdef0123456789' }, 999, 'vat')).resolves.toMatchObject({
      govStatus: 'pending',
    })
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.infakt.pl/v3/invoices/999.json')
    await expect(infakt.getInvoice({ apiKey: 'abcdef0123456789' }, '../x', 'vat')).rejects.toMatchObject({
      kind: 'notFound',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('reads a correction back from the corrective invoices, which /invoices does not serve', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { id: 1004, number: '1/KOR/12/2026', ksef_data: null }))
    await expect(infakt.getInvoice({ apiKey: 'abcdef0123456789' }, 1004, 'correction')).resolves.toMatchObject({
      externalId: 1004,
      number: '1/KOR/12/2026',
    })
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.infakt.pl/v3/corrective_invoices/1004.json')
  })

  it('creates a correction of the invoice as inFakt stored it, sent to KSeF only on request', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('/invoices/999.json')
        ? reply(200, {
            id: 999,
            uuid: corrected.uuid,
            number: '1/12/2026',
            invoice_date: '2026-12-11',
            client_id: 1003,
          })
        : reply(201, { id: 1004, number: '1/KOR/12/2026', ksef_number: null, ksef_data: null }),
    )
    await expect(infakt.createCorrection?.({ apiKey: 'abcdef0123456789' }, correction)).resolves.toEqual({
      externalId: 1004,
      number: '1/KOR/12/2026',
      govStatus: null,
      govId: null,
      url: null,
    })
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.infakt.pl/v3/invoices/999.json')
    const [postUrl, postInit] = fetchMock.mock.calls[1]
    expect(postUrl).toBe('https://api.infakt.pl/v3/corrective_invoices.json')
    expect(postInit.method).toBe('POST')
    expect(JSON.parse(postInit.body).corrective_invoice).toEqual(infaktCorrection(correction, corrected))

    await infakt.createCorrection?.({ apiKey: 'abcdef0123456789' }, { ...correction, sendToKsef: true })
    expect(fetchMock.mock.calls[3][0]).toBe('https://api.infakt.pl/v3/corrective_invoices.json?send_to_ksef=true')
  })

  it('passes on why inFakt refused a correction', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('/invoices/999.json')
        ? reply(200, {
            id: 999,
            uuid: corrected.uuid,
            number: '1/12/2026',
            invoice_date: '2026-12-11',
            client_id: 1003,
          })
        : reply(422, { error: 'Nieprawidłowe parametry', errors: { base: ['backward_correction'] } }),
    )
    await expect(infakt.createCorrection?.({ apiKey: 'abcdef0123456789' }, correction)).rejects.toMatchObject({
      kind: 'validation',
      messages: ['Nieprawidłowe parametry', 'base: backward_correction'],
    })
  })

  it("lists the exemption reasons chosen in the account's settings", async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { metainfo: {}, entities: [{ id: 3, legal_basis_rule: 'art. 43' }] }))
    await expect(infakt.listExemptions?.({ apiKey: 'abcdef0123456789' })).resolves.toEqual([
      { id: '3', label: 'art. 43' },
    ])
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.infakt.pl/v3/vat_exemptions/selected.json?limit=100')
  })
})
