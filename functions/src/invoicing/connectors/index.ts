// The invoicing connectors a workspace can connect, one at a time. See ./types.ts for the interface.

import { fake } from './fake'
import { fakturownia } from './fakturownia'
import { ifirma } from './ifirma'
import { infakt } from './infakt'
import type { InvoicingConnector } from './types'

export * from './types'

// The fake connector only exists for the emulator tests, never in a deployed project.
const testConnectors =
  process.env.FUNCTIONS_EMULATOR === 'true' && process.env.FAKE_INVOICING_URL ? [fake] : ([] as InvoicingConnector[])

export const CONNECTORS: readonly InvoicingConnector[] = [fakturownia, infakt, ifirma, ...testConnectors]

export function findConnector(id: unknown): InvoicingConnector | undefined {
  return CONNECTORS.find((connector) => connector.id === id)
}
