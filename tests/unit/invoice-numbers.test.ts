// Invoice numbers the owner types, and the number Tickness suggests so a new invoicing tool continues a series.
import { describe, expect, it } from 'vitest'
import { invoiceCounter, isInvoiceNumber, nextInvoiceNumber } from '../../shared/invoicing'

describe('nextInvoiceNumber', () => {
  it('counts on within the same month', () => {
    expect(nextInvoiceNumber('FV 12/12/2026', '2026-12-03', '2026-12-11')).toBe('FV 13/12/2026')
    expect(nextInvoiceNumber('1/12/2026', '2026-12-01', '2026-12-11')).toBe('2/12/2026')
  })

  it('restarts a monthly series in a new month or year', () => {
    expect(nextInvoiceNumber('FV 12/11/2026', '2026-11-30', '2026-12-01')).toBe('FV 1/12/2026')
    expect(nextInvoiceNumber('FV 07/12/2026', '2026-12-30', '2027-01-02')).toBe('FV 01/01/2027')
    expect(nextInvoiceNumber('2026/11/0042', '2026-11-30', '2026-12-01')).toBe('2026/12/0001')
  })

  it('restarts a yearly series only in a new year', () => {
    expect(nextInvoiceNumber('FV/2026/0099', '2026-11-30', '2026-12-01')).toBe('FV/2026/0100')
    expect(nextInvoiceNumber('FV/2026/0099', '2026-12-30', '2027-01-02')).toBe('FV/2027/0001')
  })

  it('counts on a plain counter and keeps its padding', () => {
    expect(nextInvoiceNumber('INV-0099', '2026-12-03', '2026-12-11')).toBe('INV-0100')
    expect(nextInvoiceNumber('PRO 9', '2026-12-03', '2027-01-11')).toBe('PRO 10')
  })

  it('gives up when there is no counter to find', () => {
    expect(nextInvoiceNumber('FV', '2026-12-03', '2026-12-11')).toBeNull()
    expect(nextInvoiceNumber('12/2026', '2026-12-03', '2026-12-11')).toBeNull()
  })
})

describe('isInvoiceNumber', () => {
  it('accepts one trimmed line of text', () => {
    expect(isInvoiceNumber('FV 1/12/2026')).toBe(true)
    expect(isInvoiceNumber('')).toBe(false)
    expect(isInvoiceNumber(' FV 1')).toBe(false)
    expect(isInvoiceNumber('FV\n1')).toBe(false)
    expect(isInvoiceNumber('x'.repeat(41))).toBe(false)
    expect(isInvoiceNumber(12)).toBe(false)
  })
})

describe('invoiceCounter', () => {
  it('finds the counter apart from the year and month of the issue day', () => {
    expect(invoiceCounter('FV 13/12/2026', '2026-12-11')).toBe(13)
    expect(invoiceCounter('2026/12/0042', '2026-12-11')).toBe(42)
    expect(invoiceCounter('FV/2026/0099', '2026-12-11')).toBe(99)
    expect(invoiceCounter('7', '2026-12-11')).toBe(7)
  })

  it('returns null without a counter', () => {
    expect(invoiceCounter('FV', '2026-12-11')).toBeNull()
    expect(invoiceCounter('12/2026', '2026-12-11')).toBeNull()
    expect(invoiceCounter('FV 0/12/2026', '2026-12-11')).toBeNull()
  })
})
