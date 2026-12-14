// The National Bank of Poland's average exchange rates (table A, https://api.nbp.pl). A Polish VAT invoice in a
// foreign currency converts its VAT at the NBP rate from the last business day before the issue date; connectors
// whose tool does not look the rate up itself (iFirma) send it from here. No credentials: the API is public.

import { addDays } from '../../../shared/zonedDates'
import { ConnectorError } from './connectors/types'

const NAME = 'NBP'
const PRODUCTION_URL = 'https://api.nbp.pl/api'
const REQUEST_TIMEOUT_MS = 10_000
// Long enough to span the longest run of Polish bank holidays and weekends (Christmas and New Year).
const LOOKBACK_DAYS = 10

/** NBP_API_URL points the Functions at a local mock in the emulator tests. */
function nbpBaseUrl(): string {
  return (process.env.NBP_API_URL || PRODUCTION_URL).replace(/\/+$/, '')
}

/** One table A rate: PLN per one unit of the currency, the day it took effect, and the table's number. */
export type NbpRate = { mid: number; effectiveDate: string; table: string }

/** The newest rate published before `issueDay` in an answer of `GET /exchangerates/rates/a/{code}/{from}/{to}/`. */
export function readNbpRate(value: unknown, issueDay: string): NbpRate | null {
  const rates = (value as { rates?: unknown } | null)?.rates
  if (!Array.isArray(rates)) return null
  let newest: NbpRate | null = null
  for (const rate of rates as unknown[]) {
    const { mid, effectiveDate, no } = (rate ?? {}) as Record<string, unknown>
    if (typeof mid !== 'number' || !(mid > 0) || typeof effectiveDate !== 'string' || effectiveDate >= issueDay) {
      continue
    }
    if (!newest || effectiveDate > newest.effectiveDate) {
      newest = { mid, effectiveDate, table: typeof no === 'string' ? no : '' }
    }
  }
  return newest
}

/**
 * The NBP table A rate of `currency` from the last business day before `issueDay` (`YYYY-MM-DD`). Fails with an
 * `unavailable` ConnectorError named NBP when the API cannot be reached or has no rate for the currency.
 */
export async function nbpRateBefore(currency: string, issueDay: string): Promise<NbpRate> {
  const code = currency.trim().toLowerCase()
  if (!/^[a-z]{3}$/.test(code)) throw new ConnectorError(NAME, 'unexpected', 0)
  const to = addDays(issueDay, -1)
  const from = addDays(issueDay, -LOOKBACK_DAYS)
  let response: Response
  try {
    response = await fetch(`${nbpBaseUrl()}/exchangerates/rates/a/${code}/${from}/${to}/?format=json`, {
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch {
    throw new ConnectorError(NAME, 'unavailable', 0)
  }
  // NBP answers 404 when the range has no rate, such as for a currency outside table A.
  if (response.status === 404) {
    throw new ConnectorError(NAME, 'validation', 404, [`No NBP table A rate for ${code.toUpperCase()}.`])
  }
  if (!response.ok) throw new ConnectorError(NAME, 'unavailable', response.status)
  let body: unknown = null
  try {
    body = await response.json()
  } catch {
    throw new ConnectorError(NAME, 'unexpected', response.status)
  }
  const rate = readNbpRate(body, issueDay)
  if (!rate) throw new ConnectorError(NAME, 'validation', 200, [`No NBP table A rate for ${code.toUpperCase()}.`])
  return rate
}
