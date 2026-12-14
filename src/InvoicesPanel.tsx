import { useEffect, useState } from 'react'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Checkbox from '@mui/material/Checkbox'
import Chip from '@mui/material/Chip'
import FormControlLabel from '@mui/material/FormControlLabel'
import Link from '@mui/material/Link'
import Radio from '@mui/material/Radio'
import RadioGroup from '@mui/material/RadioGroup'
import Stack from '@mui/material/Stack'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'
import TextField from '@mui/material/TextField'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import Typography from '@mui/material/Typography'
import { useAppLanguage, useTranslation } from './i18n'
import type { Catalog } from './lib/catalog'
import { localDayString } from './lib/dates'
import { readableError } from './lib/errors'
import { formatMoney } from './lib/amounts'
import { downloadBillableSummary } from './lib/billableSummaryExport'
import {
  CORRECTION_REASON_KINDS,
  type CorrectionReasonKind,
  continuedInvoiceNumber,
  type ExemptionReason,
  type InvoiceDraft,
  type InvoiceKind,
  type InvoicePreview,
  type InvoiceRecord,
  type InvoiceTaxRate,
  type InvoicingConnection,
  type InvoicingConnector,
  type LineGrouping,
  correctInvoice,
  createInvoice,
  ignoreInvoiceChanges,
  invoiceUrl,
  invoicingErrorMessage,
  listInvoicingConnectors,
  listInvoicingExemptions,
  OTHER_EXEMPTION_ID,
  previewInvoice,
  refreshInvoice,
  subscribeToInvoicingConnection,
  subscribeToInvoices,
  takesCorrection,
  takesProforma,
} from './lib/invoicing'
import {
  DEFAULT_TAX_RATE,
  LINE_GROUPINGS,
  MAX_EXEMPTION_TEXT_LENGTH,
  MAX_INVOICE_NUMBER_LENGTH,
  isInvoiceNumber,
  quantityText,
} from '../shared/invoicing'
import { EmptyState, FormMessage, ListRow, SectionCard, SectionHeading, SelectField } from './ui'

type Props = { workspaceId: string; catalog: Catalog; onOpenSettings: () => void }

function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

function lastMonth(): { startDay: string; endDay: string } {
  const today = new Date()
  return {
    startDay: localDayString(new Date(today.getFullYear(), today.getMonth() - 1, 1)),
    endDay: localDayString(new Date(today.getFullYear(), today.getMonth(), 0)),
  }
}

/** The empty state before the owner connects an invoicing service: says so plainly and leads to Settings. */
function NotConnectedState({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { t } = useTranslation()
  return (
    <EmptyState
      size="large"
      icon="plug"
      testId="invoices-not-connected"
      title={t('invoices.notConnectedTitle')}
      description={t('invoices.notConnected')}
      action={
        <Button variant="contained" size="large" onClick={onOpenSettings} data-testid="invoices-connect-service">
          {t('invoices.openSettings')}
        </Button>
      }
    />
  )
}

/**
 * Invoices in the connected invoicing tool for the workspace owner (the invoicing feature): create, then follow
 * changes. Invoices from a tool that is no longer connected stay listed, but can only be refreshed or corrected after
 * connecting that tool again.
 */
export function InvoicesPanel({ workspaceId, catalog, onOpenSettings }: Props) {
  const { t } = useTranslation()
  const [connection, setConnection] = useState<InvoicingConnection | null | undefined>(undefined)
  const [connectors, setConnectors] = useState<InvoicingConnector[]>([])
  const [invoices, setInvoices] = useState<InvoiceRecord[] | null>(null)
  const [error, setError] = useState('')

  useEffect(
    () => subscribeToInvoicingConnection(workspaceId, setConnection, (loadError) => setError(readableError(loadError))),
    [workspaceId],
  )
  useEffect(() => {
    let active = true
    listInvoicingConnectors(workspaceId).then(
      (list) => active && setConnectors(list),
      (loadError: unknown) => active && setError(invoicingErrorMessage(loadError)),
    )
    return () => {
      active = false
    }
  }, [workspaceId])
  useEffect(
    () => subscribeToInvoices(workspaceId, setInvoices, (loadError) => setError(readableError(loadError))),
    [workspaceId],
  )

  const connected = connection ? connectors.find((connector) => connector.id === connection.connectorId) : undefined
  return (
    <>
      <SectionCard labelledBy="invoices-heading">
        <SectionHeading
          id="invoices-heading"
          level={1}
          kicker={t('invoices.kicker')}
          title={t('invoices.title')}
          description={t('invoices.description')}
        />
        {error && <FormMessage severity="error">{error}</FormMessage>}
        {connection === null && <NotConnectedState onOpenSettings={onOpenSettings} />}
        {connection && connected && (
          <CreateInvoiceForm
            key={connected.id}
            workspaceId={workspaceId}
            catalog={catalog}
            connection={connection}
            connector={connected}
            connectors={connectors}
            invoices={invoices ?? []}
          />
        )}
      </SectionCard>
      <InvoiceList
        workspaceId={workspaceId}
        invoices={invoices}
        connection={connection ?? null}
        connectors={connectors}
      />
    </>
  )
}

function CreateInvoiceForm({
  workspaceId,
  catalog,
  connection,
  connector,
  connectors,
  invoices,
}: {
  workspaceId: string
  catalog: Catalog
  connection: InvoicingConnection
  connector: InvoicingConnector
  connectors: InvoicingConnector[]
  invoices: InvoiceRecord[]
}) {
  const { t } = useTranslation()
  const language = useAppLanguage()
  const [range, setRange] = useState(lastMonth)
  const [clientId, setClientId] = useState('')
  const [grouping, setGrouping] = useState<LineGrouping>('project')
  const [kind, setKind] = useState<InvoiceKind>(connector.kinds[0] ?? 'vat')
  const [taxRate, setTaxRate] = useState<InvoiceTaxRate>(() => {
    const preferred = connection.lastTaxRate ?? DEFAULT_TAX_RATE
    return connector.taxRates.includes(preferred) ? preferred : (connector.taxRates[0] ?? DEFAULT_TAX_RATE)
  })
  const [singleLineName, setSingleLineName] = useState(() => t('invoices.create.defaultLineName'))
  // What the owner typed in the number field, per document kind; until then it shows the continued number, if any.
  // The issue day the Functions use, in the browser's time zone like the draft's.
  const [today] = useState(() => localDayString(new Date()))
  const [typedNumbers, setTypedNumbers] = useState<Partial<Record<InvoiceKind, string>>>({})
  // The reasons for a VAT exemption the tool offers, loaded when the owner picks the `zw` rate.
  const [exemptions, setExemptions] = useState<ExemptionReason[] | null>(null)
  const [exemptionId, setExemptionId] = useState('')
  // The legal basis the owner types, for the reason `OTHER_EXEMPTION_ID`.
  const [exemptionText, setExemptionText] = useState('')
  const [sendToKsef, setSendToKsef] = useState(false)
  const [preview, setPreview] = useState<{ key: string; draft: InvoiceDraft; result: InvoicePreview } | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const clients = catalog.clients.filter((client) => !client.archived)
  const draft: InvoiceDraft = {
    workspaceId,
    clientId,
    startDay: range.startDay,
    endDay: range.endDay,
    timezone: browserTimeZone(),
    grouping,
    kind,
    taxRate,
    singleLineName: singleLineName.trim(),
    noProjectName: t('invoices.create.noProject'),
  }
  const needsExemption = connector.exemptions && taxRate === 'zw'
  // With one reason to choose from, it is chosen.
  const chosenExemption = exemptionId || (exemptions?.length === 1 ? exemptions[0].id : '')
  const typesExemption = needsExemption && chosenExemption === OTHER_EXEMPTION_ID
  // A tool that lists its own `other` reason has a fixed list of legal bases, not one from the account's settings.
  const ownExemptionList = exemptions?.some((exemption) => exemption.id === OTHER_EXEMPTION_ID) ?? false
  // KSeF only takes VAT invoices; a proforma is not one.
  const canSendToKsef = connector.sendToKsef && kind === 'vat'
  const continued = continuedInvoiceNumber(invoices, connector.id, kind, today)
  const number = typedNumbers[kind] ?? continued?.number ?? ''
  const previousTool = continued
    ? (connectors.find((candidate) => candidate.id === continued.previous.provider)?.name ??
      continued.previous.provider)
    : ''
  const key = JSON.stringify(draft)
  const current = preview?.key === key ? preview.result : null

  useEffect(() => {
    if (!needsExemption || exemptions !== null) return
    let active = true
    listInvoicingExemptions(workspaceId).then(
      (list) => active && setExemptions(list),
      (loadError: unknown) => active && setError(invoicingErrorMessage(loadError)),
    )
    return () => {
      active = false
    }
  }, [needsExemption, exemptions, workspaceId])
  const proformaRefused = kind === 'proforma' && !!current?.currency && !takesProforma(connector, current.currency)
  const canCreate =
    current !== null &&
    current.missing.length === 0 &&
    current.lines.length > 0 &&
    !!current.currency &&
    !proformaRefused

  function validate(): boolean {
    if (!clientId) {
      setError(t('invoices.create.chooseClient'))
      return false
    }
    if (!range.startDay || !range.endDay || range.startDay > range.endDay) {
      setError(t('reports.invalidRange'))
      return false
    }
    if (grouping === 'single' && !draft.singleLineName) {
      setError(t('invoices.create.lineNameRequired'))
      return false
    }
    return true
  }

  async function runPreview() {
    setError('')
    setNotice('')
    if (!validate()) return
    setPending(true)
    try {
      setPreview({ key, draft, result: await previewInvoice(draft) })
    } catch (previewError) {
      setError(invoicingErrorMessage(previewError))
    } finally {
      setPending(false)
    }
  }

  async function runDownloadSummary() {
    setError('')
    setNotice('')
    if (!validate()) return
    const client = clients.find((candidate) => candidate.id === clientId)
    if (!client) return
    setPending(true)
    try {
      const summary = await downloadBillableSummary({
        workspaceId,
        client,
        startDay: range.startDay,
        endDay: range.endDay,
        grouping,
        singleLineName: draft.singleLineName,
      })
      setNotice(
        [
          t('reports.billableSummary.exported', { count: summary.entryCount }),
          summary.withoutAmount > 0 ? t('reports.billableSummary.withoutAmount', { count: summary.withoutAmount }) : '',
        ]
          .filter(Boolean)
          .join(' '),
      )
    } catch (downloadError) {
      setError(downloadError instanceof Error ? downloadError.message : t('reports.billableSummary.failed'))
    } finally {
      setPending(false)
    }
  }

  async function runCreate() {
    if (!preview || !current) return
    setError('')
    setNotice('')
    const chosenNumber = number.trim()
    if (chosenNumber && !isInvoiceNumber(chosenNumber)) {
      setError(t('invoices.create.numberInvalid'))
      return
    }
    if (needsExemption && (!chosenExemption || (typesExemption && !exemptionText.trim()))) {
      setError(t('invoices.errors.exemptionRequired'))
      return
    }
    setPending(true)
    try {
      const created = await createInvoice(preview.draft, current.entryIds, {
        number: chosenNumber || null,
        exemptionId: needsExemption ? chosenExemption : null,
        exemptionText: typesExemption ? exemptionText.trim() : null,
        sendToKsef: canSendToKsef && sendToKsef,
      })
      setPreview(null)
      setTypedNumbers((typed) => ({ ...typed, [preview.draft.kind]: undefined }))
      setNotice(t('invoices.create.created', { number: created.number, connector: connector.name }))
    } catch (createError) {
      setError(invoicingErrorMessage(createError))
    } finally {
      setPending(false)
    }
  }

  const taxLabel = (rate: InvoiceTaxRate) =>
    rate === 'zw' || rate === 'np' ? t(`invoices.taxRates.${rate}`) : `${rate}%`
  const money = (minor: number) => (current?.currency ? formatMoney(minor, current.currency, language) : '')

  return (
    <Box sx={{ mt: 2.5 }}>
      {error && <FormMessage severity="error">{error}</FormMessage>}
      {notice && <FormMessage severity="success">{notice}</FormMessage>}
      <Box sx={{ display: 'grid', gap: 1.5, gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, 1fr)' } }}>
        <SelectField
          label={t('reports.filters.client')}
          value={clientId}
          onChange={(event) => setClientId(event.target.value)}
          required
        >
          <option value="">{t('invoices.create.chooseClient')}</option>
          {clients.map((client) => (
            <option key={client.id} value={client.id}>
              {client.name}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={t('invoices.create.taxRate')}
          value={taxRate}
          onChange={(event) => setTaxRate(event.target.value as InvoiceTaxRate)}
        >
          {connector.taxRates.map((rate) => (
            <option key={rate} value={rate}>
              {taxLabel(rate)}
            </option>
          ))}
        </SelectField>
        <TextField
          label={t('reports.filters.from')}
          type="date"
          value={range.startDay}
          onChange={(event) => setRange((value) => ({ ...value, startDay: event.target.value }))}
          slotProps={{ inputLabel: { shrink: true } }}
        />
        <TextField
          label={t('reports.filters.through')}
          type="date"
          value={range.endDay}
          onChange={(event) => setRange((value) => ({ ...value, endDay: event.target.value }))}
          slotProps={{ inputLabel: { shrink: true } }}
        />
        {needsExemption && (
          <SelectField
            label={t('invoices.create.exemption')}
            value={chosenExemption}
            onChange={(event) => setExemptionId(event.target.value)}
            disabled={exemptions === null}
            required
            helperText={
              exemptions?.length === 0
                ? t('invoices.create.exemptionNone', { connector: connector.name })
                : ownExemptionList
                  ? t('invoices.create.exemptionHelpListed')
                  : t('invoices.create.exemptionHelp', { connector: connector.name })
            }
            sx={{ gridColumn: '1 / -1' }}
          >
            <option value="">{t('invoices.create.chooseExemption')}</option>
            {(exemptions ?? []).map((exemption) => (
              <option key={exemption.id} value={exemption.id}>
                {exemption.id === OTHER_EXEMPTION_ID ? t('invoices.create.exemptionOther') : exemption.label}
              </option>
            ))}
          </SelectField>
        )}
        {typesExemption && (
          <TextField
            label={t('invoices.create.exemptionText')}
            value={exemptionText}
            onChange={(event) => setExemptionText(event.target.value)}
            required
            helperText={t('invoices.create.exemptionTextHelp')}
            sx={{ gridColumn: '1 / -1' }}
            slotProps={{ htmlInput: { maxLength: MAX_EXEMPTION_TEXT_LENGTH } }}
          />
        )}
      </Box>
      <Typography variant="body2" component="p" sx={{ mt: 2, mb: 0.5 }} id="invoice-kind-label">
        {t('invoices.create.kind')}
      </Typography>
      <ToggleButtonGroup
        aria-labelledby="invoice-kind-label"
        exclusive
        size="small"
        color="primary"
        value={kind}
        onChange={(_, next: InvoiceKind | null) => next && setKind(next)}
      >
        {connector.kinds.map((value) => (
          <ToggleButton key={value} value={value}>
            {t(`invoices.kinds.${value}`)}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75 }}>
        {t(`invoices.create.${kind}Help`, { connector: connector.name })}
      </Typography>
      <TextField
        label={t('invoices.create.number')}
        value={number}
        onChange={(event) => {
          const value = event.target.value
          setTypedNumbers((typed) => ({ ...typed, [kind]: value }))
        }}
        helperText={
          continued && number === continued.number
            ? t('invoices.create.numberContinues', { number: continued.previous.number, previous: previousTool })
            : t('invoices.create.numberHelp', { connector: connector.name })
        }
        sx={{ mt: 2, display: 'flex', maxWidth: 460 }}
        slotProps={{ htmlInput: { maxLength: MAX_INVOICE_NUMBER_LENGTH, 'data-testid': 'invoice-number' } }}
      />
      {canSendToKsef && (
        <Box sx={{ mt: 1 }}>
          <FormControlLabel
            control={
              <Checkbox
                size="small"
                checked={sendToKsef}
                onChange={(event) => setSendToKsef(event.target.checked)}
                slotProps={{ input: { 'aria-describedby': 'invoice-ksef-help' } }}
              />
            }
            label={t('invoices.create.sendToKsef')}
          />
          <Typography id="invoice-ksef-help" variant="body2" color="text.secondary">
            {t(sendToKsef ? 'invoices.create.sendToKsefOn' : 'invoices.create.sendToKsefOff', {
              connector: connector.name,
            })}
          </Typography>
        </Box>
      )}
      <Typography variant="body2" component="p" sx={{ mt: 2, mb: 0.5 }} id="invoice-grouping-label">
        {t('invoices.create.grouping')}
      </Typography>
      <ToggleButtonGroup
        aria-labelledby="invoice-grouping-label"
        exclusive
        size="small"
        color="primary"
        value={grouping}
        onChange={(_, next: LineGrouping | null) => next && setGrouping(next)}
        sx={{ flexWrap: 'wrap' }}
      >
        {LINE_GROUPINGS.map((value) => (
          <ToggleButton key={value} value={value}>
            {t(`invoices.groupings.${value}`)}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      {grouping === 'single' && (
        <TextField
          label={t('invoices.create.lineName')}
          value={singleLineName}
          onChange={(event) => setSingleLineName(event.target.value)}
          sx={{ mt: 2, display: 'flex', maxWidth: 460 }}
          slotProps={{ htmlInput: { maxLength: 200 } }}
        />
      )}
      <Stack direction="row" spacing={1.5} sx={{ mt: 2.5 }}>
        <Button variant="outlined" onClick={() => void runPreview()} disabled={pending}>
          {t('invoices.create.preview')}
        </Button>
        <Button variant="contained" onClick={() => void runCreate()} disabled={pending || !canCreate}>
          {t(`invoices.create.create.${kind}`)}
        </Button>
        <Button variant="text" onClick={() => void runDownloadSummary()} disabled={pending}>
          {t('invoices.create.downloadSummary')}
        </Button>
      </Stack>
      {current && (
        <Box role="status" sx={{ mt: 2.5 }}>
          {current.missing.length > 0 && (
            <FormMessage severity="error">
              {t('invoices.create.missing', {
                fields: current.missing.map((field) => t(`clientBilling.missing.${field}`)).join(', '),
              })}
            </FormMessage>
          )}
          {!current.currency && <FormMessage severity="error">{t('invoices.errors.noCurrency')}</FormMessage>}
          {proformaRefused && (
            <FormMessage severity="error">
              {t('invoices.errors.proformaCurrency', {
                connector: connector.name,
                currencies: (connector.proformaCurrencies ?? []).join(', '),
              })}
            </FormMessage>
          )}
          {current.lines.length === 0 ? (
            <EmptyState
              icon="search"
              testId="invoices-create-empty"
              title={t('invoices.create.emptyTitle')}
              description={t('invoices.create.empty')}
            />
          ) : (
            <Box sx={{ overflowX: 'auto' }}>
              <Table size="small" aria-label={t('invoices.create.previewTable')}>
                <TableHead>
                  <TableRow>
                    <TableCell>{t('invoices.columns.line')}</TableCell>
                    <TableCell align="right">{t('invoices.columns.hours')}</TableCell>
                    <TableCell align="right">{t('invoices.columns.rate')}</TableCell>
                    <TableCell align="right">{t('invoices.columns.net')}</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {current.lines.map((line) => (
                    <TableRow key={line.key}>
                      <TableCell sx={{ overflowWrap: 'anywhere' }}>{line.name}</TableCell>
                      <TableCell align="right">{quantityText(line.quantityHundredths)}</TableCell>
                      <TableCell align="right">{money(line.priceNetMinor)}</TableCell>
                      <TableCell align="right">{money(line.totalNetMinor)}</TableCell>
                    </TableRow>
                  ))}
                  <TableRow>
                    <TableCell colSpan={3} sx={{ fontWeight: 600 }}>
                      {t('invoices.columns.totalNet', { taxRate: taxLabel(taxRate) })}
                    </TableCell>
                    <TableCell align="right" sx={{ fontWeight: 600 }}>
                      {money(current.totalNetMinor)}
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </Box>
          )}
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            {t('invoices.create.summary', {
              count: current.entryIds.length,
              invoiced: current.skipped.invoiced,
              noAmount: current.skipped.noAmount,
              otherCurrency: current.skipped.otherCurrency,
            })}
          </Typography>
        </Box>
      )}
    </Box>
  )
}

/** The correction the owner is filling in, for one invoice. */
type Correcting = { id: string; reason: string; reasonKind: CorrectionReasonKind | null; sendToKsef: boolean }

/**
 * The owner's reason for a correction, in their own words and, for a tool that asks for it, as a kind of reason; and,
 * for a tool that can do it, whether the tool sends the correction to KSeF at once.
 */
function CorrectionForm({
  invoiceId,
  connector,
  value,
  onChange,
  onSubmit,
  onCancel,
  pending,
}: {
  invoiceId: string
  connector: InvoicingConnector | undefined
  value: Correcting
  onChange: (value: Correcting) => void
  onSubmit: () => void
  onCancel: () => void
  pending: boolean
}) {
  const { t } = useTranslation()
  const kindLabelId = `correction-kind-${invoiceId}`
  const ksefHelpId = `correction-ksef-help-${invoiceId}`
  return (
    <Box sx={{ mt: 1.5 }}>
      <TextField
        size="small"
        label={t('invoices.changes.reason')}
        value={value.reason}
        onChange={(event) => onChange({ ...value, reason: event.target.value })}
        slotProps={{ htmlInput: { maxLength: 500 } }}
        sx={{ display: 'flex', maxWidth: 560 }}
      />
      {connector?.correctionReasonKinds && (
        <Box sx={{ mt: 1.5 }}>
          <Typography variant="body2" component="p" id={kindLabelId}>
            {t('invoices.changes.reasonKind')}
          </Typography>
          <RadioGroup
            name={kindLabelId}
            value={value.reasonKind ?? ''}
            onChange={(event) =>
              onChange({
                ...value,
                reasonKind: CORRECTION_REASON_KINDS.find((kind) => kind === event.target.value) ?? null,
              })
            }
            aria-labelledby={kindLabelId}
          >
            {CORRECTION_REASON_KINDS.map((kind) => (
              <FormControlLabel
                key={kind}
                value={kind}
                control={<Radio size="small" />}
                label={t(`invoices.changes.reasonKinds.${kind}`)}
              />
            ))}
          </RadioGroup>
        </Box>
      )}
      {connector?.sendToKsef && (
        <Box sx={{ mt: 1 }}>
          <FormControlLabel
            control={
              <Checkbox
                size="small"
                checked={value.sendToKsef}
                onChange={(event) => onChange({ ...value, sendToKsef: event.target.checked })}
                slotProps={{ input: { 'aria-describedby': ksefHelpId } }}
              />
            }
            label={t('invoices.changes.sendToKsef')}
          />
          <Typography id={ksefHelpId} variant="body2" color="text.secondary">
            {t(value.sendToKsef ? 'invoices.changes.sendToKsefOn' : 'invoices.changes.sendToKsefOff', {
              connector: connector.name,
            })}
          </Typography>
        </Box>
      )}
      <Stack direction="row" spacing={1.5} sx={{ mt: 1.5 }}>
        <Button variant="contained" onClick={onSubmit} disabled={pending}>
          {t('invoices.changes.createCorrection')}
        </Button>
        <Button onClick={onCancel} disabled={pending}>
          {t('common.cancel')}
        </Button>
      </Stack>
    </Box>
  )
}

function InvoiceList({
  workspaceId,
  invoices,
  connection,
  connectors,
}: {
  workspaceId: string
  invoices: InvoiceRecord[] | null
  connection: InvoicingConnection | null
  connectors: InvoicingConnector[]
}) {
  const { t } = useTranslation()
  const language = useAppLanguage()
  const [pendingId, setPendingId] = useState('')
  const [correcting, setCorrecting] = useState<Correcting | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  async function act(invoiceId: string, work: () => Promise<string>) {
    setError('')
    setNotice('')
    setPendingId(invoiceId)
    try {
      setNotice(await work())
    } catch (actionError) {
      setError(invoicingErrorMessage(actionError))
    } finally {
      setPendingId('')
    }
  }

  const toolName = (provider: string) => connectors.find((connector) => connector.id === provider)?.name ?? provider

  function submitCorrection(invoice: InvoiceRecord, connector: InvoicingConnector | undefined) {
    const reason = correcting?.reason.trim() ?? ''
    if (!reason) {
      setError(t('invoices.changes.reasonRequired'))
      return
    }
    const reasonKind = connector?.correctionReasonKinds ? (correcting?.reasonKind ?? null) : null
    if (connector?.correctionReasonKinds && !reasonKind) {
      setError(t('invoices.errors.correctionReasonKindRequired'))
      return
    }
    const sendToKsef = Boolean(connector?.sendToKsef && correcting?.sendToKsef)
    void act(invoice.id, async () => {
      const correction = await correctInvoice(workspaceId, invoice.id, reason, browserTimeZone(), {
        reasonKind,
        sendToKsef,
      })
      setCorrecting(null)
      return correction
        ? t('invoices.changes.corrected', { number: correction.number, connector: toolName(correction.provider) })
        : t('invoices.changes.recordedWithoutCorrection')
    })
  }

  return (
    <SectionCard labelledBy="invoice-list-heading">
      <SectionHeading
        id="invoice-list-heading"
        kicker={t('invoices.list.kicker')}
        title={t('invoices.list.title')}
        description={t('invoices.list.description')}
      />
      {error && <FormMessage severity="error">{error}</FormMessage>}
      {notice && <FormMessage severity="success">{notice}</FormMessage>}
      {invoices !== null && invoices.length === 0 && (
        <EmptyState
          size="large"
          icon="invoices"
          testId="invoices-list-empty"
          title={t('invoices.list.empty')}
          description={t('invoices.list.emptyHint')}
        />
      )}
      {invoices?.map((invoice) => {
        const connector = connectors.find((candidate) => candidate.id === invoice.provider)
        const invoiceTool = toolName(invoice.provider)
        // Refreshing and correcting call the invoice's tool, so they need that tool to be the connected one.
        const toolConnected = connection?.connectorId === invoice.provider
        const url = invoiceUrl(invoice, connection)
        return (
          <ListRow key={invoice.id} sx={{ flexDirection: 'column', alignItems: 'stretch' }}>
            <Stack
              direction={{ xs: 'column', sm: 'row' }}
              spacing={1}
              sx={{ justifyContent: 'space-between', alignItems: { sm: 'center' } }}
            >
              <Box sx={{ minWidth: 0 }}>
                <Typography variant="body1" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
                  {invoice.number ?? t('invoices.list.unconfirmed')} · {invoice.clientName}
                </Typography>
                <Typography variant="body2" color="text.secondary">
                  {`${invoiceTool} · ${t(`invoices.kinds.${invoice.kind}`)}`}
                  {invoice.correctsNumber && ` · ${t('invoices.list.corrects', { number: invoice.correctsNumber })}`}
                  {` · ${invoice.startDay} – ${invoice.endDay} · `}
                  {formatMoney(invoice.totalNetMinor, invoice.currency, language)} {t('invoices.list.net')}
                  {invoice.govStatus && ` · KSeF: ${invoice.govStatus}`}
                </Typography>
                {invoice.expectedNumber && invoice.number && invoice.expectedNumber !== invoice.number && (
                  <Typography variant="body2" color="warning.main">
                    {t('invoices.list.numberDiffers', {
                      expected: invoice.expectedNumber,
                      connector: invoiceTool,
                    })}
                  </Typography>
                )}
              </Box>
              <Stack direction="row" spacing={1} sx={{ flexShrink: 0, alignItems: 'center' }}>
                {url && (
                  <Link href={url} target="_blank" rel="noopener noreferrer">
                    {t('invoices.list.open')}
                  </Link>
                )}
                {toolConnected && invoice.externalId !== null && (
                  <Button
                    size="small"
                    onClick={() =>
                      void act(invoice.id, async () => {
                        await refreshInvoice(workspaceId, invoice.id)
                        return t('invoices.list.refreshed', { connector: invoiceTool })
                      })
                    }
                    disabled={pendingId === invoice.id}
                  >
                    {t('invoices.list.refresh')}
                  </Button>
                )}
              </Stack>
            </Stack>
            {!toolConnected && (invoice.externalId !== null || invoice.changedCount > 0) && (
              <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                {t('invoices.list.toolDisconnected', { connector: invoiceTool })}
              </Typography>
            )}
            {invoice.changedCount > 0 && (
              <Box sx={{ mt: 1.5 }}>
                <Chip
                  color="warning"
                  variant="outlined"
                  label={t('invoices.changes.count', { count: invoice.changedCount })}
                />
                <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                  {invoice.kind !== 'vat'
                    ? t('invoices.changes.proformaHelp', { connector: invoiceTool })
                    : connector && !takesCorrection(connector, invoice.currency)
                      ? t('invoices.changes.currencyHelp', {
                          connector: invoiceTool,
                          currencies: (connector.correctionCurrencies ?? []).join(', '),
                        })
                      : t('invoices.changes.vatHelp')}
                </Typography>
                {correcting?.id === invoice.id ? (
                  <CorrectionForm
                    invoiceId={invoice.id}
                    connector={connector}
                    value={correcting}
                    onChange={setCorrecting}
                    onSubmit={() => submitCorrection(invoice, connector)}
                    onCancel={() => setCorrecting(null)}
                    pending={pendingId === invoice.id}
                  />
                ) : (
                  <Stack direction="row" spacing={1} sx={{ mt: 1.5 }}>
                    {invoice.kind === 'vat' &&
                      toolConnected &&
                      connector?.corrections &&
                      takesCorrection(connector, invoice.currency) && (
                        <Button
                          size="small"
                          variant="outlined"
                          onClick={() =>
                            setCorrecting({
                              id: invoice.id,
                              reason: t('invoices.changes.defaultReason'),
                              reasonKind: null,
                              sendToKsef: false,
                            })
                          }
                          disabled={pendingId === invoice.id}
                        >
                          {t('invoices.changes.correct')}
                        </Button>
                      )}
                    <Button
                      size="small"
                      onClick={() =>
                        void act(invoice.id, async () => {
                          const count = await ignoreInvoiceChanges(workspaceId, invoice.id)
                          return t('invoices.changes.ignored', { count })
                        })
                      }
                      disabled={pendingId === invoice.id}
                    >
                      {t('invoices.changes.ignore')}
                    </Button>
                  </Stack>
                )}
              </Box>
            )}
          </ListRow>
        )
      })}
    </SectionCard>
  )
}
