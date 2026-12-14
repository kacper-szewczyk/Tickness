// Emulator test for what every invoicing connector shares: the list of tools, one connected tool at a time, invoices
// that remember their tool, and entries that are never billed twice across tools. The fake connector of
// functions/src/invoicing/connectors/fake.ts talks to a mock served here at FAKE_INVOICING_URL, and Fakturownia to a
// small mock at FAKTUROWNIA_URL_TEMPLATE (both in functions/.env.demo-ticknest). Needs ENABLE_INVOICING=true. Run with
// `npm run test:emulators` from the repository root.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { after, before, test } from 'node:test'
import { deleteApp, initializeApp } from 'firebase-admin/app'
import { FieldValue, getFirestore, Timestamp } from 'firebase-admin/firestore'

const PROJECT_ID = 'demo-ticknest'
const FAKE_PORT = 4600
const FAKTUROWNIA_PORT = 4599
const FAKE_KEY = 'fake-key-5678'
const FAKTUROWNIA_TOKEN = 'valid-token-1234'

if (!process.env.FIREBASE_EMULATOR_HUB || !process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error('Run this test through the Firebase emulators: npm run test:emulators')
}

const emulators = await (await fetch(`http://${process.env.FIREBASE_EMULATOR_HUB}/emulators`)).json()
const AUTH_URL = `http://${emulators.auth.host}:${emulators.auth.port}`
const FUNCTIONS_URL = `http://${emulators.functions.host}:${emulators.functions.port}`

const app = initializeApp({ projectId: PROJECT_ID }, 'invoicing-connectors-test')
const db = getFirestore(app)
const HOUR = 60 * 60 * 1000
// 2026-05-04 09:00 UTC, a Monday.
const BASE = Date.UTC(2026, 4, 4, 9)

// ---------------------------------------------------------------------------------------------------------------------
// Mock tools

function jsonServer(handle) {
  return createServer((request, response) => {
    let raw = ''
    request.on('data', (chunk) => (raw += chunk))
    request.on('end', () => {
      const send = (status, body) => {
        response.writeHead(status, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify(body))
      }
      handle(request, new URL(request.url, 'http://mock').pathname, raw ? JSON.parse(raw) : null, send)
    })
  })
}

const fake = { invoices: [], corrections: [], nextId: 1 }

const fakeServer = jsonServer((request, path, body, send) => {
  if (request.headers['x-api-key'] !== FAKE_KEY) return send(401, { messages: [] })
  if (request.method === 'GET' && path === '/account') return send(200, { name: 'Test account' })
  if (request.method === 'GET' && path === '/exemptions') return send(200, [{ id: '7', label: 'art. 113 ust. 1' }])
  if (request.method === 'POST' && path === '/invoices') {
    fake.invoices.push(body)
    const id = `inv-${fake.nextId++}`
    // Like a tool that numbers from its own series, it gives the number RENUMBER another one.
    const number = body.number === 'RENUMBER' ? `R/${id}` : (body.number ?? `T/${id}`)
    return send(201, { id, number })
  }
  if (request.method === 'POST' && path === '/corrections') {
    fake.corrections.push(body)
    const id = `cor-${fake.nextId++}`
    return send(201, { id, number: `K/${id}` })
  }
  const single = /^\/invoices\/([\w-]+)$/.exec(path)
  if (request.method === 'GET' && single) {
    return send(200, { id: single[1], number: `T/${single[1]}`, ksefStatus: 'sent', ksefNumber: 'KSEF-9' })
  }
  return send(404, { messages: [] })
})

// Enough of Fakturownia to connect: the account check lists invoices.
const fakturowniaServer = jsonServer((request, path, _body, send) => {
  if (request.headers.authorization !== `Bearer ${FAKTUROWNIA_TOKEN}`) return send(401, { code: 'error' })
  if (request.method === 'GET' && path === '/acme/invoices.json') return send(200, [])
  return send(404, { code: 'error' })
})

// ---------------------------------------------------------------------------------------------------------------------
// Helpers

let workspaceRef
let owner

async function signUp() {
  const response = await fetch(`${AUTH_URL}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-api-key`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${randomUUID()}@example.test`, password: 'test-password', returnSecureToken: true }),
  })
  const body = await response.json()
  assert.equal(response.status, 200, JSON.stringify(body))
  return { uid: body.localId, idToken: body.idToken }
}

async function call(user, name, data) {
  const response = await fetch(`${FUNCTIONS_URL}/${PROJECT_ID}/europe-west1/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.idToken}` },
    body: JSON.stringify({ data: { workspaceId: workspaceRef.id, ...data } }),
  })
  const body = await response.json()
  return body.error
    ? { ok: false, status: body.error.status, details: body.error.details }
    : { ok: true, ...body.result }
}

const connect = (connectorId, credentials) => call(owner, 'connectInvoicing', { connectorId, credentials })
const disconnect = (connectorId) => call(owner, 'disconnectInvoicing', { connectorId })

function invoiceDraft(overrides = {}) {
  return {
    clientId: 'acme',
    startDay: '2026-05-01',
    endDay: '2026-05-31',
    timezone: 'UTC',
    grouping: 'project',
    kind: 'vat',
    taxRate: '23',
    singleLineName: 'Services',
    noProjectName: 'Other work',
    ...overrides,
  }
}

async function writeEntry(id, { startHour = 0, hours = 1 } = {}) {
  await workspaceRef
    .collection('timeEntries')
    .doc(id)
    .set({
      userId: owner.uid,
      userDisplayName: 'Owner',
      description: 'Work',
      clientId: 'acme',
      clientName: 'Acme',
      projectId: 'site',
      projectName: 'Website',
      taskId: null,
      taskName: null,
      billable: true,
      startAt: Timestamp.fromMillis(BASE + startHour * HOUR),
      endAt: Timestamp.fromMillis(BASE + (startHour + hours) * HOUR),
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    })
}

async function waitFor(read, check, what, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    last = await read()
    if (check(last)) return last
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  assert.fail(`${what} did not settle: ${JSON.stringify(last)}`)
}

const rateOf = (id) => async () => (await workspaceRef.collection('entryRates').doc(id).get()).data()
const invoicedOf = (id) => async () => (await workspaceRef.collection('invoicedEntries').doc(id).get()).data()
const invoiceOf = async (id) => (await workspaceRef.collection('invoices').doc(id).get()).data()

before(async () => {
  await new Promise((resolve) => fakeServer.listen(FAKE_PORT, '127.0.0.1', resolve))
  await new Promise((resolve) => fakturowniaServer.listen(FAKTUROWNIA_PORT, '127.0.0.1', resolve))
  owner = await signUp()
  workspaceRef = db.collection('workspaces').doc()
  const now = FieldValue.serverTimestamp()
  await workspaceRef.set({ name: 'Connectors', ownerUid: owner.uid, weekStartsOn: 1, createdAt: now, updatedAt: now })
  await workspaceRef.collection('members').doc(owner.uid).set({
    uid: owner.uid,
    email: 'owner@example.test',
    displayName: 'Owner',
    role: 'owner',
    status: 'active',
    joinedAt: now,
  })
  await workspaceRef
    .collection('clients')
    .doc('acme')
    .set({
      name: 'Acme',
      archived: false,
      billing: {
        buyerType: 'company',
        legalName: 'Acme Sp. z o.o.',
        taxIdKind: 'nip',
        taxId: '5252445767',
        street: 'Prosta 1',
        postcode: '00-001',
        city: 'Warszawa',
        country: 'PL',
        email: 'billing@acme.test',
        currency: '',
      },
      createdAt: now,
      updatedAt: now,
    })
  await workspaceRef
    .collection('rates')
    .doc('workspace')
    .set({ level: 'workspace', currency: 'PLN', hourlyRateMinor: 10000, updatedBy: owner.uid, updatedAt: now })

  await writeEntry('e1', { startHour: 0, hours: 2 })
  await writeEntry('e2', { startHour: 24, hours: 1 })
  for (const id of ['e1', 'e2']) await waitFor(rateOf(id), (data) => data?.amountMinor > 0, id, 180_000)
})

after(async () => {
  fakeServer.close()
  fakturowniaServer.close()
  await deleteApp(app)
})

// ---------------------------------------------------------------------------------------------------------------------

test('the owner sees each tool with its fields, and never a stored value', async () => {
  const listed = await call(owner, 'listInvoicingConnectors', {})
  assert.equal(listed.ok, true, JSON.stringify(listed))
  const byId = Object.fromEntries(listed.connectors.map((connector) => [connector.id, connector]))
  assert.deepEqual(
    byId.fakturownia.credentialFields.map((field) => field.id),
    ['subdomain', 'apiToken'],
  )
  assert.equal(byId.fakturownia.sendToKsef, false)
  assert.deepEqual(
    byId.infakt.credentialFields.map((field) => field.id),
    ['apiKey'],
  )
  assert.equal(byId.infakt.sendToKsef, true)
  assert.equal(byId.infakt.exemptions, true)
  assert.equal(byId.infakt.corrections, true)
  assert.equal(byId.infakt.correctionReasonKinds, true)
  assert.equal(byId.fakturownia.correctionReasonKinds, false)
  assert.equal(byId.fake.name, 'Test invoicing')
  assert.equal(byId.fake.corrections, true)
  assert.equal(byId.fake.correctionCurrencies, null)
  assert.deepEqual(byId.ifirma.correctionCurrencies, ['PLN'])

  const unknown = await connect('nope', { apiKey: FAKE_KEY })
  assert.equal(unknown.details.reason, 'unknownConnector')
})

test('one tool at a time: another one is refused until the first is disconnected', async () => {
  const wrong = await connect('fake', { apiKey: 'wrong-key-0000' })
  assert.equal(wrong.details.reason, 'connector.unauthorized')
  assert.equal(wrong.details.connector, 'Test invoicing')

  const connected = await connect('fake', { apiKey: FAKE_KEY })
  assert.equal(connected.ok, true, JSON.stringify(connected))
  const integration = (await workspaceRef.collection('integrations').doc('fake').get()).data()
  assert.equal(integration.provider, 'fake')
  assert.equal(integration.accountLabel, 'Test invoicing')
  assert.equal(integration.last4, '5678')
  assert.equal(integration.apiKey, undefined)

  const other = await connect('fakturownia', { subdomain: 'acme', apiToken: FAKTUROWNIA_TOKEN })
  assert.equal(other.status, 'FAILED_PRECONDITION')
  assert.equal(other.details.reason, 'otherConnected')
  assert.equal(other.details.connector, 'Test invoicing')
  assert.equal((await workspaceRef.collection('integrationSecrets').doc('fakturownia').get()).exists, false)

  // Connecting the same tool again replaces its key.
  const again = await connect('fake', { apiKey: FAKE_KEY })
  assert.equal(again.ok, true, JSON.stringify(again))
})

test('an invoice goes to the connected tool and remembers it', async () => {
  const preview = await call(owner, 'previewInvoice', invoiceDraft())
  assert.deepEqual(preview.entryIds, ['e1', 'e2'])
  const created = await call(owner, 'createInvoice', { ...invoiceDraft(), entryIds: preview.entryIds })
  assert.equal(created.ok, true, JSON.stringify(created))
  assert.equal(created.provider, 'fake')

  const sent = fake.invoices.at(-1)
  assert.equal(sent.kind, 'vat')
  assert.equal(sent.sellDay, '2026-05-31')
  assert.equal(sent.taxRate, '23')
  assert.equal(sent.exemptionId, null)
  assert.equal(sent.sendToKsef, false)
  assert.equal(sent.buyer.billing.legalName, 'Acme Sp. z o.o.')
  assert.deepEqual(sent.lines, [
    { name: 'Website', quantityHundredths: 300, priceNetMinor: 10000, totalNetMinor: 30000 },
  ])

  const invoice = await invoiceOf(created.invoiceId)
  assert.equal(invoice.provider, 'fake')
  assert.equal(invoice.externalId, created.externalId)
  assert.equal(typeof invoice.externalId, 'string')
  assert.equal(invoice.number, created.number)
  assert.equal((await invoicedOf('e1')()).provider, 'fake')

  const refreshed = await call(owner, 'refreshInvoice', { invoiceId: created.invoiceId })
  assert.equal(refreshed.ok, true, JSON.stringify(refreshed))
  assert.equal((await invoiceOf(created.invoiceId)).govId, 'KSEF-9')
})

test("a correction goes to the invoice's tool with only the changed lines", async () => {
  const [invoiceDoc] = (await workspaceRef.collection('invoices').where('provider', '==', 'fake').get()).docs
  await workspaceRef
    .collection('timeEntries')
    .doc('e1')
    .update({ endAt: Timestamp.fromMillis(BASE + HOUR) })
  await waitFor(invoicedOf('e1'), (data) => data?.status === 'changed', 'e1 change')

  const correct = (options) =>
    call(owner, 'correctInvoice', { invoiceId: invoiceDoc.id, reason: 'Fewer hours', timezone: 'UTC', ...options })
  // A tool with kinds of reasons needs one, and only a known one.
  const sentBefore = fake.corrections.length
  const noKind = await correct({})
  assert.equal(noKind.details?.reason, 'correctionReasonKindRequired', JSON.stringify(noKind))
  const badKind = await correct({ reasonKind: 'refund' })
  assert.equal(badKind.status, 'INVALID_ARGUMENT')
  assert.equal(fake.corrections.length, sentBefore)

  const corrected = await correct({ reasonKind: 'mistake', sendToKsef: true })
  assert.equal(corrected.ok, true, JSON.stringify(corrected))
  const sent = fake.corrections.at(-1)
  assert.equal(sent.externalId, invoiceDoc.data().externalId)
  assert.equal(sent.reason, 'Fewer hours')
  assert.equal(sent.reasonKind, 'mistake')
  assert.equal(sent.sendToKsef, true)
  assert.deepEqual(
    sent.lines.map((line) => [line.before.name, line.before.quantityHundredths, line.after.quantityHundredths]),
    [['Website', 300, 200]],
  )
  // Every line as it should be, for a tool that takes the corrected state.
  assert.deepEqual(
    sent.allLines.map((line) => [line.name, line.quantityHundredths]),
    invoiceDoc.data().lines.map((line) => [line.name, line.name === 'Website' ? 200 : line.quantityHundredths]),
  )
  assert.equal(sent.exemptionId, null)
  const correction = await invoiceOf(corrected.correction.invoiceId)
  assert.equal(correction.provider, 'fake')
  assert.equal(correction.kind, 'correction')
  assert.equal(correction.reasonKind, 'mistake')
  assert.equal(correction.sendToKsef, true)
})

test('an invoice takes the number the owner chose, unless another invoice of its kind has it', async () => {
  await writeEntry('e3', { startHour: 48, hours: 1 })
  await waitFor(rateOf('e3'), (data) => data?.amountMinor > 0, 'e3')
  const preview = await call(owner, 'previewInvoice', invoiceDraft())
  assert.deepEqual(preview.entryIds, ['e3'])
  const create = (number) => call(owner, 'createInvoice', { ...invoiceDraft(), entryIds: preview.entryIds, number })

  const invalid = await create('FV\n1')
  assert.equal(invalid.status, 'INVALID_ARGUMENT')
  const [issued] = (await workspaceRef.collection('invoices').where('kind', '==', 'vat').get()).docs
  const taken = await create(issued.data().number)
  assert.equal(taken.status, 'ALREADY_EXISTS')
  assert.equal(taken.details.reason, 'numberTaken')
  assert.equal(await invoicedOf('e3')(), undefined)

  const sentBefore = fake.invoices.length
  const created = await create(' FV 5/05/2026 ')
  assert.equal(created.ok, true, JSON.stringify(created))
  assert.equal(fake.invoices.length, sentBefore + 1)
  assert.equal(fake.invoices.at(-1).number, 'FV 5/05/2026')
  assert.equal((await invoiceOf(created.invoiceId)).number, 'FV 5/05/2026')

  // Without a number, the tool numbered the earlier invoice in its own series.
  assert.equal(fake.invoices.at(-2).number, null)
})

test('an exempt invoice needs a reason from the tool, and goes to KSeF only on request', async () => {
  const listed = await call(owner, 'listInvoicingExemptions', {})
  assert.equal(listed.ok, true, JSON.stringify(listed))
  assert.deepEqual(listed.exemptions, [{ id: '7', label: 'art. 113 ust. 1' }])

  await writeEntry('e4', { startHour: 72, hours: 1 })
  await waitFor(rateOf('e4'), (data) => data?.amountMinor > 0, 'e4')
  const draft = invoiceDraft({ taxRate: 'zw' })
  const preview = await call(owner, 'previewInvoice', draft)
  assert.deepEqual(preview.entryIds, ['e4'])
  const create = (options) => call(owner, 'createInvoice', { ...draft, entryIds: preview.entryIds, ...options })

  const noReason = await create({})
  assert.equal(noReason.status, 'INVALID_ARGUMENT')
  assert.equal(noReason.details.reason, 'exemptionRequired')
  assert.equal((await create({ exemptionId: '7', sendToKsef: 'yes' })).status, 'INVALID_ARGUMENT')
  assert.equal((await create({ exemptionId: '../7' })).status, 'INVALID_ARGUMENT')
  assert.equal(await invoicedOf('e4')(), undefined)

  const created = await create({ exemptionId: '7', sendToKsef: true })
  assert.equal(created.ok, true, JSON.stringify(created))
  const sent = fake.invoices.at(-1)
  assert.equal(sent.taxRate, 'zw')
  assert.equal(sent.exemptionId, '7')
  assert.equal(sent.sendToKsef, true)
  const invoice = await invoiceOf(created.invoiceId)
  assert.equal(invoice.exemptionId, '7')
  assert.equal(invoice.sendToKsef, true)
})

test('an exemption can take a legal basis in the owner’s words', async () => {
  await writeEntry('e5', { startHour: 96, hours: 1 })
  await waitFor(rateOf('e5'), (data) => data?.amountMinor > 0, 'e5')
  const draft = invoiceDraft({ taxRate: 'zw' })
  const preview = await call(owner, 'previewInvoice', draft)
  assert.deepEqual(preview.entryIds, ['e5'])
  const create = (options) => call(owner, 'createInvoice', { ...draft, entryIds: preview.entryIds, ...options })

  const noText = await create({ exemptionId: 'other', exemptionText: '  ' })
  assert.equal(noText.details.reason, 'exemptionRequired')
  assert.equal((await create({ exemptionId: 'other', exemptionText: 'a\nb' })).status, 'INVALID_ARGUMENT')
  assert.equal((await create({ exemptionId: 'other', exemptionText: 'x'.repeat(201) })).status, 'INVALID_ARGUMENT')

  const created = await create({ exemptionId: 'other', exemptionText: ' art. 43 ust. 1 pkt 2 ' })
  assert.equal(created.ok, true, JSON.stringify(created))
  assert.equal(fake.invoices.at(-1).exemptionText, 'art. 43 ust. 1 pkt 2')
  assert.equal((await invoiceOf(created.invoiceId)).exemptionText, 'art. 43 ust. 1 pkt 2')
})

test('an invoice notes the chosen number when the tool gives it another one', async () => {
  await writeEntry('e6', { startHour: 120, hours: 1 })
  await waitFor(rateOf('e6'), (data) => data?.amountMinor > 0, 'e6')
  const preview = await call(owner, 'previewInvoice', invoiceDraft())
  assert.deepEqual(preview.entryIds, ['e6'])
  const created = await call(owner, 'createInvoice', {
    ...invoiceDraft(),
    entryIds: preview.entryIds,
    number: 'RENUMBER',
  })
  assert.equal(created.ok, true, JSON.stringify(created))
  const invoice = await invoiceOf(created.invoiceId)
  assert.match(invoice.number, /^R\//)
  assert.equal(invoice.expectedNumber, 'RENUMBER')
  // A number the tool kept as chosen leaves no note.
  const [kept] = (await workspaceRef.collection('invoices').where('number', '==', 'FV 5/05/2026').get()).docs
  assert.equal(kept.data().expectedNumber, undefined)
})

test('after switching tools, entries billed in the first one are not billed again', async () => {
  assert.equal((await disconnect('fake')).ok, true)
  assert.equal((await workspaceRef.collection('integrationSecrets').doc('fake').get()).exists, false)

  const connected = await connect('fakturownia', { subdomain: 'acme', apiToken: FAKTUROWNIA_TOKEN })
  assert.equal(connected.ok, true, JSON.stringify(connected))

  const preview = await call(owner, 'previewInvoice', invoiceDraft())
  assert.deepEqual(preview.entryIds, [])
  assert.equal(preview.skipped.invoiced, 6)

  // Fakturownia sends invoices to KSeF by its own settings, so it cannot be asked to.
  const ksef = await call(owner, 'createInvoice', { ...invoiceDraft(), entryIds: [], sendToKsef: true })
  assert.equal(ksef.details.reason, 'notSupported')

  // The invoices of the first tool stay, but only that tool can refresh or correct them.
  const [invoiceDoc] = (await workspaceRef.collection('invoices').where('kind', '==', 'vat').get()).docs
  assert.equal(invoiceDoc.data().provider, 'fake')
  const refreshed = await call(owner, 'refreshInvoice', { invoiceId: invoiceDoc.id })
  assert.equal(refreshed.details.reason, 'notConnected')
  assert.equal(refreshed.details.connector, 'Test invoicing')

  assert.equal((await disconnect('fakturownia')).ok, true)
})
