// The interface every invoicing connector implements. A connector turns Tickness's invoice model (shared/invoicing.ts)
// and a client's billing details (shared/clientBilling.ts) into one invoicing tool's API calls. functions/src/invoicing/
// invoices.ts holds everything else: the preview, locking, records and change tracking, the same for every connector.
//
// To add a connector, add a module next to this one, register it in ./index.ts, and add its locale strings
// (`invoices.connectors.{id}` in src/locales). Settings, the invoice flow and the Firestore rules need no change.

import type { ClientBilling, MissingInvoiceField, PersonBillingDetails } from '../../../../shared/clientBilling'
import type { InvoiceKind, InvoiceLine, InvoiceTaxRate } from '../../../../shared/invoicing'
import type { ErrorReason } from '../../errorMessages'

/**
 * A value the owner types to connect, such as an account address or an API token. Settings shows one text field per
 * entry, labelled by `invoices.connectors.{connectorId}.fields.{id}` in the locales. `secret` fields are typed as
 * passwords and only their last four characters are shown back.
 */
export type CredentialField = { id: string; secret: boolean; maxLength: number }

/** The credentials of a connected account, by credential field ID. Stored in `integrationSecrets/{connectorId}`. */
export type Credentials = Record<string, string>

/** What the owner sees about a connection, in `integrations/{connectorId}`: never a secret itself. */
export type ConnectionSummary = {
  /** Which account, such as `mycompany.fakturownia.pl`. */
  accountLabel: string
  /** The last four characters of the secret credential. */
  last4: string
}

/**
 * A failed call to the tool, mapped from its HTTP status. `messages` are the tool's own validation messages, which
 * name the field to fix. `noSeller` is a validation error for an account without the seller's company details.
 */
export type ConnectorErrorKind = 'unauthorized' | 'notFound' | 'validation' | 'noSeller' | 'unavailable' | 'unexpected'

export class ConnectorError extends Error {
  readonly connectorName: string
  readonly kind: ConnectorErrorKind
  readonly status: number
  readonly messages: string[]

  constructor(connectorName: string, kind: ConnectorErrorKind, status: number, messages: string[] = []) {
    super(`${connectorName} request failed (${kind}, HTTP ${status})`)
    this.connectorName = connectorName
    this.kind = kind
    this.status = status
    this.messages = messages
  }
}

/** A credential the owner typed is not valid. `reason` is a key of functions/src/errorMessages.ts. */
export class CredentialsError extends Error {
  readonly reason: ErrorReason

  constructor(reason: ErrorReason) {
    super(reason)
    this.reason = reason
  }
}

/** The buyer of an invoice: the Tickness client's name and billing details. */
export type InvoiceBuyer = {
  clientName: string
  billing: ClientBilling
  person: PersonBillingDetails | undefined
}

/** One invoice line as the connector sends it: a quantity in hours, a net unit price and the net total. */
export type ConnectorLine = Pick<InvoiceLine, 'name' | 'quantityHundredths' | 'priceNetMinor' | 'totalNetMinor'>

export type NewInvoice = {
  kind: InvoiceKind
  /** The number the owner chose, which the tool must use; null lets the tool number the invoice in its own series. */
  number: string | null
  /** The issue date, `YYYY-MM-DD`. */
  issueDay: string
  /** The sell date: the last day of the period. */
  sellDay: string
  currency: string
  taxRate: InvoiceTaxRate
  /** The tool's ID of the reason for the VAT exemption, for the `zw` rate in a tool with `exemptions`; else null. */
  exemptionId: string | null
  /**
   * The legal basis of the exemption in the owner's own words, when they chose the reason `OTHER_EXEMPTION_ID`; else
   * null.
   */
  exemptionText: string | null
  /** Whether the tool sends the invoice to KSeF as soon as it creates it; only for a tool with `sendToKsef`. */
  sendToKsef: boolean
  buyer: InvoiceBuyer
  lines: ConnectorLine[]
}

/** A reason for a VAT exemption, as the tool lists it: such as `art. 113 ust. 1` with its description. */
export type ExemptionReason = { id: string; label: string }

/**
 * The exemption reason a connector may list for a basis the owner types themselves, for a tool that takes the legal
 * basis as text rather than from a list of its own.
 */
export const OTHER_EXEMPTION_ID = 'other'

/**
 * Why an invoice is corrected, for a tool with `correctionReasonKinds`: a `mistake` on the invoice, such as hours
 * recorded wrongly, or an `other` reason, such as a discount agreed afterwards.
 */
export type CorrectionReasonKind = 'mistake' | 'other'
export const CORRECTION_REASON_KINDS: readonly CorrectionReasonKind[] = ['mistake', 'other']

/**
 * A correction of an issued VAT invoice. `lines` holds only the lines whose quantity changed, each as it is on the
 * invoice (`before`) and as it should be (`after`), at the same unit price.
 */
export type NewCorrection = {
  externalId: ExternalId
  /** The owner's own reason, in their words. */
  reason: string
  /** The kind of reason, for a tool with `correctionReasonKinds`; else null. */
  reasonKind: CorrectionReasonKind | null
  issueDay: string
  currency: string
  taxRate: InvoiceTaxRate
  /** Whether the tool sends the correction to KSeF as soon as it creates it; only for a tool with `sendToKsef`. */
  sendToKsef: boolean
  lines: { before: ConnectorLine; after: ConnectorLine }[]
  /**
   * Every line of the invoice as it should be after the correction, unchanged lines too, in the invoice's order: for a
   * tool that takes a correction as the invoice's corrected state rather than as the changed lines.
   */
  allLines: ConnectorLine[]
  /** The corrected invoice's exemption reason and the basis the owner typed, at the `zw` rate; else null. */
  exemptionId: string | null
  exemptionText: string | null
}

/** What a stored invoice record is: an invoice of one of the kinds, or a correction of one. */
export type RecordKind = InvoiceKind | 'correction'

/** The tool's ID of an invoice. */
export type ExternalId = number | string

/** What Tickness keeps of an invoice in the tool. */
export type RemoteInvoice = {
  externalId: ExternalId
  /** The number the tool gave the invoice. */
  number: string
  /** The invoice's KSeF status and KSeF number, as the tool reports them; `null` until it has sent the invoice. */
  govStatus: string | null
  govId: string | null
  /** A link that opens the invoice, if the tool has one. */
  url: string | null
}

export interface InvoicingConnector {
  /** The document ID under `integrations` and `integrationSecrets`, and the `provider` of invoice records. */
  readonly id: string
  /** The tool's name, used in error messages. */
  readonly name: string
  readonly credentialFields: readonly CredentialField[]
  /** The documents Tickness can create in the tool. */
  readonly kinds: readonly InvoiceKind[]
  /** The tax rates the tool accepts on a line. */
  readonly taxRates: readonly InvoiceTaxRate[]
  /** Whether Tickness can issue correction invoices through the tool (`createCorrection`). */
  readonly corrections: boolean
  /**
   * Whether the owner says what kind of reason a correction has (`CorrectionReasonKind`), besides the reason in their
   * own words. Only for a tool with `corrections`.
   */
  readonly correctionReasonKinds: boolean
  /**
   * Whether the tool can send an invoice to KSeF as soon as it creates it. The owner chooses it per invoice; otherwise
   * the invoice stays a draft that the owner sends from the tool.
   */
  readonly sendToKsef: boolean
  /**
   * Whether an invoice at the `zw` rate needs the reason for the exemption, from `listExemptions`. Without it the tool
   * takes the reason from its own settings.
   */
  readonly exemptions: boolean
  /** The currencies the tool takes a proforma in; null for any currency. */
  readonly proformaCurrencies: readonly string[] | null
  /** The currencies of the invoices the tool takes a correction of, for a tool with `corrections`; null for any. */
  readonly correctionCurrencies: readonly string[] | null

  /**
   * Normalizes the credentials the owner typed, or the stored ones, keyed by credential field ID. Throws
   * CredentialsError for an invalid value.
   */
  readCredentials(input: Record<string, unknown>): Credentials
  summary(credentials: Credentials): ConnectionSummary
  /** What a client lacks for an invoice in this tool. */
  missingBuyerFields(
    billing: ClientBilling | undefined,
    person: PersonBillingDetails | undefined,
  ): MissingInvoiceField[]

  /** Checks the credentials with the cheapest authenticated call. Throws ConnectorError when they are wrong. */
  verify(credentials: Credentials): Promise<void>
  createInvoice(credentials: Credentials, invoice: NewInvoice): Promise<RemoteInvoice>
  /** Reads an invoice or a correction back: its number and KSeF status. */
  getInvoice(credentials: Credentials, externalId: ExternalId, kind: RecordKind): Promise<RemoteInvoice>
  createCorrection?(credentials: Credentials, correction: NewCorrection): Promise<RemoteInvoice>
  /** The reasons for a VAT exemption the account offers, for a tool with `exemptions`. */
  listExemptions?(credentials: Credentials): Promise<ExemptionReason[]>
}

/** What the web app needs to show a connector in Settings and on the Invoices page. */
export type ConnectorDescription = Pick<
  InvoicingConnector,
  | 'id'
  | 'name'
  | 'credentialFields'
  | 'kinds'
  | 'taxRates'
  | 'corrections'
  | 'correctionReasonKinds'
  | 'sendToKsef'
  | 'exemptions'
  | 'proformaCurrencies'
  | 'correctionCurrencies'
>

export function describeConnector(connector: InvoicingConnector): ConnectorDescription {
  const {
    id,
    name,
    credentialFields,
    kinds,
    taxRates,
    corrections,
    correctionReasonKinds,
    sendToKsef,
    exemptions,
    proformaCurrencies,
    correctionCurrencies,
  } = connector
  return {
    id,
    name,
    credentialFields,
    kinds,
    taxRates,
    corrections,
    correctionReasonKinds,
    sendToKsef,
    exemptions,
    proformaCurrencies,
    correctionCurrencies,
  }
}
