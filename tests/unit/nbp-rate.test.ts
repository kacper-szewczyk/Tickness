// The NBP table A rate lookup that iFirma's invoices in a foreign currency need.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nbpRateBefore, readNbpRate } from '../../functions/src/invoicing/nbpRate'
import { ConnectorError } from '../../functions/src/invoicing/connectors/types'

describe('readNbpRate', () => {
  it('takes the newest rate published before the issue day', () => {
    const answer = {
      rates: [
        { no: '235/A/NBP/2026', effectiveDate: '2026-12-03', mid: 4.21 },
        { no: '236/A/NBP/2026', effectiveDate: '2026-12-04', mid: 4.22 },
        { no: '237/A/NBP/2026', effectiveDate: '2026-12-07', mid: 4.23 },
      ],
    }
    // An invoice issued on Monday 7 December takes Friday's rate, not Monday's.
    expect(readNbpRate(answer, '2026-12-07')).toEqual({
      mid: 4.22,
      effectiveDate: '2026-12-04',
      table: '236/A/NBP/2026',
    })
  })

  it('returns null without a usable rate', () => {
    expect(readNbpRate({ rates: [] }, '2026-12-08')).toBeNull()
    expect(readNbpRate({ rates: [{ effectiveDate: '2026-12-01', mid: 0 }] }, '2026-12-08')).toBeNull()
    expect(readNbpRate(null, '2026-12-08')).toBeNull()
  })
})

describe('nbpRateBefore', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('asks for the ten days before the issue day', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ rates: [{ no: '1/A/NBP/2027', effectiveDate: '2026-12-31', mid: 4.3 }] })),
    )
    expect((await nbpRateBefore('USD', '2027-01-02')).mid).toBe(4.3)
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.nbp.pl/api/exchangerates/rates/a/usd/2026-12-23/2027-01-01/?format=json',
    )
  })

  it('fails as NBP for a currency without a rate or an unreachable API', async () => {
    fetchMock.mockResolvedValueOnce(new Response('Not Found', { status: 404 }))
    await expect(nbpRateBefore('XYZ', '2026-12-08')).rejects.toMatchObject({ connectorName: 'NBP', kind: 'validation' })
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'))
    await expect(nbpRateBefore('EUR', '2026-12-08')).rejects.toMatchObject({ kind: 'unavailable' })
    await expect(nbpRateBefore('E1', '2026-12-08')).rejects.toBeInstanceOf(ConnectorError)
  })
})
