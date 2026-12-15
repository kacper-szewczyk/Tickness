// The iFirma connector's request signing and its mapping of Tickness invoices to iFirma's API, against a mocked fetch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  IFIRMA_CORRECTION_REASONS,
  IFIRMA_EXEMPTIONS,
  ifirma,
  ifirmaContractor,
  ifirmaCorrection,
  ifirmaDocument,
  ifirmaErrorKind,
  ifirmaExportInvoice,
  IFIRMA_NP_NOTES,
  ifirmaInvoice,
  ifirmaLegalBasis,
  ifirmaLine,
  ifirmaRate,
  readCreatedId,
  readIfirmaExternalId,
  readIfirmaRow,
} from '../../functions/src/invoicing/connectors/ifirma'
import { ifirmaAuthHeader, ifirmaHmac } from '../../functions/src/invoicing/connectors/ifirmaAuth'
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
  country: 'pl',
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

const other = { name: 'Design', quantityHundredths: 200, priceNetMinor: 10000, totalNetMinor: 20000 }
const lowered = { ...line, quantityHundredths: 950, totalNetMinor: 142500 }

const correction: NewCorrection = {
  externalId: 'kraj|2026-12-11|55',
  reason: 'Change in hours worked',
  reasonKind: 'mistake',
  issueDay: '2026-12-15',
  currency: 'PLN',
  taxRate: '23',
  sendToKsef: false,
  lines: [{ before: line, after: lowered }],
  allLines: [lowered, other],
  exemptionId: null,
  exemptionText: null,
}

const euCompany = { ...company, taxIdKind: 'euVat' as const, taxId: 'DE123456789', country: 'de', postcode: '10115' }
const usCompany = { ...company, taxIdKind: 'other' as const, taxId: '12-3456789', country: 'US', postcode: '10001' }
const npInvoice: NewInvoice = {
  ...invoice,
  taxRate: 'np',
  buyer: { clientName: 'Acme', billing: euCompany, person: undefined },
}

const credentials = { login: 'owner@acme.test', invoiceKey: 'EAB0D8ACF3308F3B' }

describe('ifirmaHmac', () => {
  it('reads the key as the bytes its hex text encodes, as in iFirma’s FAQ', () => {
    expect(ifirmaHmac('111111', '222222')).toBe('cec153ee6350475f117a307111e2bd7d83034925')
    // The FAQ's other result reads the key as text, which iFirma rejects.
    expect(ifirmaHmac('111111', '222222')).not.toBe('1558ab6c5ab2b0d1cd129b9ad11527cf33486705')
  })
})

describe('ifirmaAuthHeader', () => {
  it('signs the URL without its query, the login, the key name and the body', () => {
    const header = ifirmaAuthHeader({
      url: 'https://www.ifirma.pl/iapi/faktury.json?dataOd=2026-12-11',
      login: 'owner',
      keyName: 'faktura',
      keyHex: '111111',
      body: '{"a":1}',
    })
    const hash = ifirmaHmac('111111', 'https://www.ifirma.pl/iapi/faktury.jsonownerfaktura{"a":1}')
    expect(header).toBe(`IAPIS user=owner, hmac-sha1=${hash}`)
  })
})

describe('readCredentials', () => {
  it('trims the login and normalizes the key to upper-case hex', () => {
    expect(ifirma.readCredentials({ login: ' owner ', invoiceKey: 'eab0 d8ac f330 8f3b' })).toEqual({
      login: 'owner',
      invoiceKey: 'EAB0D8ACF3308F3B',
    })
  })

  it('refuses a missing login and a key that is not hex bytes', () => {
    expect(() => ifirma.readCredentials({ login: '', invoiceKey: 'EAB0D8AC' })).toThrow(CredentialsError)
    expect(() => ifirma.readCredentials({ login: 'owner', invoiceKey: 'not-a-key' })).toThrow(CredentialsError)
    expect(() => ifirma.readCredentials({ login: 'owner', invoiceKey: 'EAB0D8ACF' })).toThrow(CredentialsError)
  })

  it('shows the login and the key’s last four characters', () => {
    expect(ifirma.summary(credentials)).toEqual({ accountLabel: 'owner@acme.test', last4: '8F3B' })
  })
})

describe('ifirmaContractor', () => {
  it('maps a company with a NIP, falling back to the client name', () => {
    expect(ifirmaContractor('Acme', company, undefined)).toEqual({
      Nazwa: 'Acme',
      NIP: '5252445767',
      Ulica: 'Prosta 1',
      KodPocztowy: '00-001',
      Miejscowosc: 'Warszawa',
      KodKraju: 'PL',
      Email: 'billing@acme.test',
      OsobaFizyczna: false,
    })
  })

  it('splits an EU VAT number into its prefix and number', () => {
    const eu = { ...company, taxIdKind: 'euVat' as const, taxId: 'DE 123456789', country: 'DE' }
    expect(ifirmaContractor('Acme', eu, undefined)).toMatchObject({ PrefiksUE: 'DE', NIP: '123456789' })
    const none = { ...company, taxIdKind: 'none' as const, taxId: '' }
    expect(ifirmaContractor('Acme', none, undefined)).not.toHaveProperty('NIP')
  })

  it('maps a private person', () => {
    const person = {
      firstName: 'Jan',
      lastName: 'Kowalski',
      street: 'Krótka 2',
      postcode: '30-001',
      city: 'Kraków',
      email: '',
    }
    expect(ifirmaContractor('Jan K.', { buyerType: 'person', country: 'PL', currency: '' }, person)).toEqual({
      Nazwa: 'Jan Kowalski',
      Ulica: 'Krótka 2',
      KodPocztowy: '30-001',
      Miejscowosc: 'Kraków',
      KodKraju: 'PL',
      OsobaFizyczna: true,
    })
  })
})

describe('ifirmaRate and ifirmaLine', () => {
  it('sends percentages as fractions and an exemption without a rate', () => {
    expect(ifirmaRate('23')).toEqual({ StawkaVat: 0.23, TypStawkiVat: 'PRC' })
    expect(ifirmaRate('0')).toEqual({ StawkaVat: 0, TypStawkiVat: 'PRC' })
    expect(ifirmaRate('zw')).toEqual({ StawkaVat: null, TypStawkiVat: 'ZW' })
    expect(() => ifirmaRate('np')).toThrow(ConnectorError)
  })

  it('sends hours and the net unit price as decimals', () => {
    expect(ifirmaLine(line, '8', false)).toEqual({
      NazwaPelna: 'Development',
      Ilosc: 10.5,
      CenaJednostkowa: 150,
      Jednostka: 'h',
      StawkaVat: 0.08,
      TypStawkiVat: 'PRC',
      PKWiU: '',
      GTU: 'BRAK',
    })
    expect(ifirmaLine(line, '23', true)).toMatchObject({ NazwaPelnaObca: 'Development', JednostkaObca: 'h' })
  })
})

describe('ifirmaDocument', () => {
  it('picks the endpoint by kind and currency', () => {
    expect(ifirmaDocument({ ...invoice, currency: 'PLN' })).toBe('kraj')
    expect(ifirmaDocument({ ...invoice, currency: 'EUR' })).toBe('waluta')
    expect(ifirmaDocument({ ...invoice, kind: 'proforma', currency: 'PLN' })).toBe('proforma')
    expect(() => ifirmaDocument({ ...invoice, kind: 'proforma', currency: 'EUR' })).toThrow(ConnectorError)
  })

  it('sends np to the export-of-services endpoint by the buyer’s country', () => {
    expect(ifirmaDocument(npInvoice)).toBe('uslugiue')
    expect(ifirmaDocument({ ...npInvoice, currency: 'USD' })).toBe('uslugiue')
    const us = { ...npInvoice, buyer: { ...npInvoice.buyer, billing: usCompany } }
    expect(ifirmaDocument(us)).toBe('uslugi')
    const person = {
      ...npInvoice,
      buyer: { ...npInvoice.buyer, billing: { buyerType: 'person' as const, country: 'NO', currency: '' } },
    }
    expect(ifirmaDocument(person)).toBe('uslugi')
  })

  it('refuses np on a proforma or for a buyer in Poland', () => {
    expect(() => ifirmaDocument({ ...npInvoice, kind: 'proforma' })).toThrow(ConnectorError)
    const polish = { ...npInvoice, buyer: { ...npInvoice.buyer, billing: company } }
    expect(() => ifirmaDocument(polish)).toThrow(ConnectorError)
  })
})

describe('ifirmaLegalBasis', () => {
  it('takes a listed basis by its ID, or the owner’s words for other', () => {
    expect(ifirmaLegalBasis({ exemptionId: 'art113_1', exemptionText: null })).toBe('art. 113 ust. 1 ustawy o VAT')
    expect(ifirmaLegalBasis({ exemptionId: 'other', exemptionText: ' art. 43 ust. 1 pkt 2 ' })).toBe(
      'art. 43 ust. 1 pkt 2',
    )
    expect(() => ifirmaLegalBasis({ exemptionId: 'other', exemptionText: '' })).toThrow(ConnectorError)
    expect(() => ifirmaLegalBasis({ exemptionId: 'unknown', exemptionText: null })).toThrow(ConnectorError)
  })

  it('lists every basis with a label, and other last', () => {
    expect(IFIRMA_EXEMPTIONS.at(-1)?.id).toBe('other')
    expect(IFIRMA_EXEMPTIONS.slice(0, -1).every((reason) => reason.label)).toBe(true)
  })
})

describe('ifirmaInvoice', () => {
  it('builds a domestic VAT invoice', () => {
    expect(ifirmaInvoice(invoice, 'kraj', null)).toEqual({
      LiczOd: 'NET',
      DataWystawienia: '2026-12-11',
      DataSprzedazy: '2026-11-30',
      FormatDatySprzedazy: 'MSC',
      Zaplacono: 0,
      SposobZaplaty: 'PRZ',
      RodzajPodpisuOdbiorcy: 'BPO',
      WidocznyNumerGios: false,
      NazwaSeriiNumeracji: 'default',
      Numer: null,
      Pozycje: [ifirmaLine(line, '23', false)],
      Kontrahent: ifirmaContractor('Acme', company, undefined),
    })
  })

  it('builds an invoice in a foreign currency with the NBP rate', () => {
    expect(ifirmaInvoice({ ...invoice, currency: 'eur' }, 'waluta', 4.2134)).toMatchObject({
      TypSprzedazy: 'KRAJOWA',
      Waluta: 'EUR',
      KursWalutyWidoczny: true,
      KursWalutyZDniaPoprzedzajacegoDzienWystawieniaFaktury: 4.2134,
      Jezyk: 'en',
    })
  })

  it('builds a proforma without sale fields', () => {
    const body = ifirmaInvoice({ ...invoice, kind: 'proforma' }, 'proforma', null)
    expect(body).toMatchObject({ TypFakturyKrajowej: 'SPRZ', NumerZamowienia: 'Tickness 2026-11-30' })
    expect(body).not.toHaveProperty('DataSprzedazy')
    expect(body).not.toHaveProperty('Zaplacono')
  })

  it('sends the counter of a chosen number, and refuses one without a counter', () => {
    expect(ifirmaInvoice({ ...invoice, number: 'FV 13/12/2026' }, 'kraj', null).Numer).toBe(13)
    expect(() => ifirmaInvoice({ ...invoice, number: 'FV' }, 'kraj', null)).toThrow(ConnectorError)
  })

  it('adds the legal basis of an exemption', () => {
    const exempt = { ...invoice, taxRate: 'zw' as const, exemptionId: 'art113_9' }
    expect(ifirmaInvoice(exempt, 'kraj', null).PodstawaPrawna).toBe('art. 113 ust. 9 ustawy o VAT')
    expect(ifirmaInvoice(invoice, 'kraj', null)).not.toHaveProperty('PodstawaPrawna')
  })
})

describe('ifirmaExportInvoice', () => {
  it('builds an np invoice in PLN for an EU business, with the reverse-charge note', () => {
    expect(ifirmaExportInvoice(npInvoice, 'uslugiue', null)).toEqual({
      NazwaUslugi: 'Development',
      Zaplacono: 0,
      DataWystawienia: '2026-12-11',
      DataSprzedazy: '2026-11-30',
      FormatDatySprzedazy: 'MSC',
      DataObowiazkuPodatkowego: '2026-11-30',
      SposobZaplaty: 'PRZ',
      NazwaSeriiNumeracji: 'default',
      Jezyk: 'en',
      Waluta: 'PLN',
      RodzajPodpisuOdbiorcy: 'BPO',
      Uwagi: IFIRMA_NP_NOTES.uslugiue,
      WidocznyNumerGios: false,
      Numer: null,
      Pozycje: [{ ...ifirmaLine(line, '0', true), StawkaVat: 0, TypStawkiVat: 'PRC' }],
      Kontrahent: { ...ifirmaContractor('Acme', euCompany, undefined), Kraj: 'Germany' },
    })
  })

  it('builds an np invoice in a foreign currency for a business outside the EU, under art. 28b', () => {
    const us = { ...npInvoice, currency: 'usd', number: '7/12/2026', buyer: { ...npInvoice.buyer, billing: usCompany } }
    const body = ifirmaExportInvoice(us, 'uslugi', 3.9876)
    expect(body).toMatchObject({
      UslugaSwiadczonaTrybArt28b: true,
      Waluta: 'USD',
      KursWalutyWidoczny: true,
      KursWalutyZDniaPoprzedzajacegoDzienWystawieniaFaktury: 3.9876,
      Uwagi: IFIRMA_NP_NOTES.uslugi,
      Numer: '7',
      Kontrahent: { NIP: '123456789', KodKraju: 'US', Kraj: 'United States' },
    })
    expect(body).not.toHaveProperty('Zaplacono')
  })

  it('writes Greece as EL', () => {
    const greek = { ...euCompany, taxId: 'EL123456789', country: 'GR' }
    const body = ifirmaExportInvoice({ ...npInvoice, buyer: { ...npInvoice.buyer, billing: greek } }, 'uslugiue', null)
    expect(body.Kontrahent).toMatchObject({ KodKraju: 'EL', PrefiksUE: 'EL', Kraj: 'Greece' })
  })

  it('refuses an EU business without an EU VAT number, but takes a person', () => {
    const noVat = {
      ...npInvoice,
      buyer: { ...npInvoice.buyer, billing: { ...euCompany, taxIdKind: 'other' as const } },
    }
    expect(() => ifirmaExportInvoice(noVat, 'uslugiue', null)).toThrow(ConnectorError)
    const person = {
      ...npInvoice,
      buyer: {
        clientName: 'Hans',
        billing: { buyerType: 'person' as const, country: 'DE', currency: '' },
        person: { firstName: 'Hans', lastName: 'M', street: 'A 1', postcode: '10115', city: 'Berlin', email: '' },
      },
    }
    expect(ifirmaExportInvoice(person, 'uslugiue', null).Kontrahent).toMatchObject({ OsobaFizyczna: true })
  })

  it('keeps np off the domestic endpoints', () => {
    expect(() => ifirmaInvoice(npInvoice, 'kraj', null)).toThrow(ConnectorError)
  })
})

describe('ifirmaCorrection', () => {
  it('sends every line as it should be, with the reason code and the owner’s reason', () => {
    expect(ifirmaCorrection(correction)).toEqual({
      PowodKorekty: 'POMYLKI',
      PowodKorektyNaWydruku: true,
      SpelnionoWarunki: true,
      DataWystawienia: '2026-12-15',
      SposobZaplaty: 'PRZ',
      RodzajPodpisuOdbiorcy: 'BPO',
      Uwagi: 'Change in hours worked',
      Pozycje: [ifirmaLine(lowered, '23', false), ifirmaLine(other, '23', false)],
    })
  })

  it('maps the kinds of reason to iFirma’s codes', () => {
    expect(IFIRMA_CORRECTION_REASONS).toEqual({ mistake: 'POMYLKI', other: 'OBOW_RABAT' })
    expect(ifirmaCorrection({ ...correction, reasonKind: 'other' }).PowodKorekty).toBe('OBOW_RABAT')
  })

  it('adds the exemption’s legal basis to each line', () => {
    const body = ifirmaCorrection({ ...correction, taxRate: 'zw', exemptionId: 'other', exemptionText: 'art. 113' })
    expect(body.Pozycje).toEqual([
      expect.objectContaining({ TypStawkiVat: 'ZW', StawkaVat: null, PodstawaPrawna: 'art. 113' }),
      expect.objectContaining({ PodstawaPrawna: 'art. 113' }),
    ])
  })

  it('refuses a correction in a currency other than PLN', () => {
    expect(() => ifirmaCorrection({ ...correction, currency: 'EUR' })).toThrow(ConnectorError)
  })
})

describe('answers', () => {
  it('maps iFirma’s answer codes to error kinds', () => {
    expect(ifirmaErrorKind(401)).toBe('unauthorized')
    expect(ifirmaErrorKind(403)).toBe('unauthorized')
    expect(ifirmaErrorKind(201)).toBe('validation')
    expect(ifirmaErrorKind(499)).toBe('validation')
    expect(ifirmaErrorKind(100)).toBe('unavailable')
    expect(ifirmaErrorKind(999)).toBe('unexpected')
  })

  it('reads the ID of a new invoice', () => {
    expect(readCreatedId({ Kod: 0, Identyfikator: '1244512' })).toBe('1244512')
    expect(readCreatedId({ Kod: 0, Identyfikator: 77 })).toBe('77')
    expect(() => readCreatedId({ Kod: 0 })).toThrow(ConnectorError)
  })

  it('reads an external ID back, and refuses anything else', () => {
    expect(readIfirmaExternalId('waluta|2026-12-11|55')).toEqual({
      document: 'waluta',
      issueDay: '2026-12-11',
      id: '55',
    })
    expect(() => readIfirmaExternalId('kraj|2026-12-11|../55')).toThrow(ConnectorError)
    expect(() => readIfirmaExternalId(55)).toThrow(ConnectorError)
  })

  it('reads a list row', () => {
    expect(
      readIfirmaRow({ FakturaId: 55, PelnyNumer: '2/12/2026', KsefNumer: 'KSEF-1', KsefStatus: 'PRZYJETA' }, 'x'),
    ).toEqual({ externalId: 'x', number: '2/12/2026', govStatus: 'PRZYJETA', govId: 'KSEF-1', url: null })
    expect(readIfirmaRow({ FakturaId: 55 }, 'x')).toBeNull()
  })
})

describe('requests', () => {
  const fetchMock = vi.fn()
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const ok = (fields: Record<string, unknown>) => reply(200, { response: { Kod: 0, Informacja: '', ...fields } })
  const listRow = (id: number, number: string, extra: Record<string, unknown> = {}) => ({
    FakturaId: id,
    PelnyNumer: number,
    KsefNumer: '',
    KsefStatus: '',
    ...extra,
  })

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('verifies with a signed read of today’s invoices', async () => {
    fetchMock.mockResolvedValueOnce(ok({ Wynik: [] }))
    await ifirma.verify(credentials)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toMatch(/^https:\/\/www\.ifirma\.pl\/iapi\/faktury\.json\?dataOd=\d{4}-\d{2}-\d{2}&/)
    const signed = ifirmaAuthHeader({
      url,
      login: credentials.login,
      keyName: 'faktura',
      keyHex: credentials.invoiceKey,
      body: '',
    })
    expect(init.headers.Authentication).toBe(signed)
    expect(init.redirect).toBe('error')
  })

  it('maps error answers, which can come with HTTP 200', async () => {
    fetchMock.mockResolvedValueOnce(reply(200, { response: { Kod: 403, Informacja: 'Nieprawidłowy hash.' } }))
    await expect(ifirma.verify(credentials)).rejects.toMatchObject({
      kind: 'unauthorized',
      messages: ['Nieprawidłowy hash.'],
    })
    fetchMock.mockResolvedValueOnce(reply(429, {}))
    await expect(ifirma.verify(credentials)).rejects.toMatchObject({ kind: 'unavailable' })
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'))
    await expect(ifirma.verify(credentials)).rejects.toMatchObject({ kind: 'unavailable', status: 0 })
  })

  it('creates a domestic invoice, sends it to KSeF, and reads its number back from the day’s list', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/fakturakraj.json')) return ok({ Identyfikator: '55' })
      if (url.includes('/ksef/send/')) return ok({})
      return ok({ Wynik: [listRow(54, '1/12/2026'), listRow(55, '2/12/2026', { KsefStatus: 'WYSLANA' })] })
    })
    const created = await ifirma.createInvoice(credentials, { ...invoice, sendToKsef: true })
    expect(created).toEqual({
      externalId: 'kraj|2026-12-11|55',
      number: '2/12/2026',
      govStatus: 'WYSLANA',
      govId: null,
      url: null,
    })
    const urls = fetchMock.mock.calls.map(([url]) => url)
    expect(urls[0]).toBe('https://www.ifirma.pl/iapi/fakturakraj.json')
    expect(urls[1]).toBe('https://www.ifirma.pl/iapi/fakturakraj/ksef/send/55.json')
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ DataWysylki: null })
    expect(urls[2]).toBe(
      'https://www.ifirma.pl/iapi/faktury.json?dataOd=2026-12-11&dataDo=2026-12-11&strona=1&iloscNaStronie=100',
    )
  })

  it('keeps the invoice when the KSeF submission fails', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/fakturakraj.json')) return ok({ Identyfikator: '55' })
      if (url.includes('/ksef/send/')) return reply(200, { response: { Kod: 202, Informacja: 'Brak KSeF.' } })
      return ok({ Wynik: [listRow(55, '2/12/2026')] })
    })
    const created = await ifirma.createInvoice(credentials, { ...invoice, sendToKsef: true })
    expect(created).toMatchObject({ number: '2/12/2026', govStatus: 'error' })
  })

  it('creates an invoice in a foreign currency with the NBP rate of the day before', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith('https://api.nbp.pl/')) {
        return reply(200, { rates: [{ no: '237/A/NBP/2026', effectiveDate: '2026-12-10', mid: 4.2134 }] })
      }
      if (url.endsWith('/fakturawaluta.json')) return ok({ Identyfikator: 56 })
      return ok({ Wynik: [listRow(56, '3/12/2026')] })
    })
    const created = await ifirma.createInvoice(credentials, { ...invoice, currency: 'EUR' })
    expect(created.externalId).toBe('waluta|2026-12-11|56')
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.nbp.pl/api/exchangerates/rates/a/eur/2026-12-01/2026-12-10/?format=json',
    )
    const body = JSON.parse(fetchMock.mock.calls[1][1].body)
    expect(body.KursWalutyZDniaPoprzedzajacegoDzienWystawieniaFaktury).toBe(4.2134)
  })

  it('creates an np invoice in a foreign currency, sends it to KSeF and reads it back from the invoice list', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.startsWith('https://api.nbp.pl/')) {
        return reply(200, { rates: [{ no: '237/A/NBP/2026', effectiveDate: '2026-12-10', mid: 4.2134 }] })
      }
      if (url.endsWith('/fakturaeksportuslugue.json')) return ok({ Identyfikator: '57' })
      if (url.includes('/ksef/send/')) return ok({})
      return ok({ Wynik: [listRow(57, '4/12/2026')] })
    })
    const created = await ifirma.createInvoice(credentials, { ...npInvoice, currency: 'EUR', sendToKsef: true })
    expect(created).toMatchObject({ externalId: 'uslugiue|2026-12-11|57', number: '4/12/2026' })
    const urls = fetchMock.mock.calls.map(([url]) => url)
    expect(urls[1]).toBe('https://www.ifirma.pl/iapi/fakturaeksportuslugue.json')
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({
      Waluta: 'EUR',
      KursWalutyZDniaPoprzedzajacegoDzienWystawieniaFaktury: 4.2134,
    })
    expect(urls[2]).toBe('https://www.ifirma.pl/iapi/fakturaeksportuslugue/ksef/send/57.json')
    expect(urls[3]).toMatch(/\/faktury\.json\?/)
  })

  it('creates an np invoice in PLN for a buyer outside the EU without an NBP rate', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/fakturaeksportuslug.json')) return ok({ Identyfikator: '58' })
      return ok({ Wynik: [listRow(58, '5/12/2026')] })
    })
    const us = { ...npInvoice, buyer: { ...npInvoice.buyer, billing: usCompany } }
    const created = await ifirma.createInvoice(credentials, us)
    expect(created.externalId).toBe('uslugi|2026-12-11|58')
    expect(fetchMock.mock.calls[0][0]).toBe('https://www.ifirma.pl/iapi/fakturaeksportuslug.json')
  })

  it('refuses to correct an np invoice', async () => {
    await expect(
      ifirma.createCorrection!(credentials, { ...correction, externalId: 'uslugiue|2026-12-11|57', taxRate: 'np' }),
    ).rejects.toMatchObject({ kind: 'validation' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reads a proforma back from the proforma list', async () => {
    fetchMock.mockResolvedValueOnce(ok({ Wynik: [listRow(9, 'PRO 1/12/2026')] }))
    const remote = await ifirma.getInvoice(credentials, 'proforma|2026-12-11|9', 'proforma')
    expect(remote.number).toBe('PRO 1/12/2026')
    expect(fetchMock.mock.calls[0][0]).toContain('/proformy.json?dataOd=2026-12-11')
  })

  it('keeps the ID when the new invoice is not listed yet', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith('/fakturakraj.json') ? ok({ Identyfikator: '57' }) : ok({ Wynik: [] }),
    )
    const created = await ifirma.createInvoice(credentials, { ...invoice, number: 'FV 4/12/2026' })
    expect(created).toMatchObject({ externalId: 'kraj|2026-12-11|57', number: 'FV 4/12/2026' })
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).Numer).toBe(4)
  })

  it('creates a correction of a domestic invoice, sends it to KSeF, and reads it back', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/fakturakraj/korekta/55.json')) return ok({ Identyfikator: '152212' })
      if (url.includes('/ksef/send/')) return ok({})
      return ok({ Wynik: [listRow(152212, '1/12/2026/kor')] })
    })
    const created = await ifirma.createCorrection?.(credentials, { ...correction, sendToKsef: true })
    expect(created).toEqual({
      externalId: 'korekta|2026-12-15|152212',
      number: '1/12/2026/kor',
      govStatus: null,
      govId: null,
      url: null,
    })
    const urls = fetchMock.mock.calls.map(([url]) => url)
    expect(urls[0]).toBe('https://www.ifirma.pl/iapi/fakturakraj/korekta/55.json')
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual(ifirmaCorrection(correction))
    expect(urls[1]).toBe('https://www.ifirma.pl/iapi/fakturakraj/korekta/ksef/send/152212.json')
    expect(urls[2]).toContain('/faktury.json?dataOd=2026-12-15&dataDo=2026-12-15')
  })

  it('keeps the correction’s ID when it is not listed, and reads it back later', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('/korekta/') ? ok({ Identyfikator: '152212' }) : ok({ Wynik: [] }),
    )
    await expect(ifirma.createCorrection?.(credentials, correction)).resolves.toMatchObject({
      externalId: 'korekta|2026-12-15|152212',
      number: '152212',
    })
    fetchMock.mockReset()
    fetchMock.mockResolvedValueOnce(ok({ Wynik: [listRow(152212, '1/12/2026/kor')] }))
    await expect(ifirma.getInvoice(credentials, 'korekta|2026-12-15|152212', 'correction')).resolves.toMatchObject({
      number: '1/12/2026/kor',
    })
  })

  it('refuses to correct an invoice in a foreign currency, without a request', async () => {
    await expect(
      ifirma.createCorrection?.(credentials, { ...correction, externalId: 'waluta|2026-12-11|56' }),
    ).rejects.toMatchObject({ kind: 'validation' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('lists the legal bases without a request', async () => {
    expect(await ifirma.listExemptions?.(credentials)).toEqual(IFIRMA_EXEMPTIONS)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
