// iFirma's request signing (https://api.ifirma.pl/naglowek-autoryzacji/). Every request carries an `Authentication`
// header with the account's login and an HMAC-SHA1 of the request, keyed by the API key of the module the request
// belongs to (`faktura` for invoices). Pure: no network.

import { createHmac } from 'node:crypto'

/** The API keys iFirma generates, one per module; invoices use `faktura`. */
export type IfirmaKeyName = 'faktura' | 'abonent' | 'rachunek' | 'wydatek'

/**
 * HMAC-SHA1 of `message` as lowercase hex. iFirma shows the key as hex text, and the key is the bytes it encodes:
 * `EAB0D8ACF3308F3B` is the eight bytes 0xEA 0xB0 …, not the sixteen characters.
 */
export function ifirmaHmac(keyHex: string, message: string): string {
  return createHmac('sha1', Buffer.from(keyHex, 'hex')).update(message, 'utf8').digest('hex')
}

/**
 * The `Authentication` header of a request. The signed message is the URL without its query string, then the login,
 * the key's module name and the body exactly as sent (empty for a GET).
 */
export function ifirmaAuthHeader(request: {
  url: string
  login: string
  keyName: IfirmaKeyName
  keyHex: string
  body: string
}): string {
  const url = request.url.split('?')[0]
  const hash = ifirmaHmac(request.keyHex, `${url}${request.login}${request.keyName}${request.body}`)
  return `IAPIS user=${request.login}, hmac-sha1=${hash}`
}
