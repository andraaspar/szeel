import { describe, expect, it } from 'vitest'
import { fmt, fmtPrecision, roundTo } from './format'

describe('fmt', () => {
  it('drops trailing zeros', () => {
    expect(fmt(1.5, 3)).toBe('1.5')
    expect(fmt(2, 3)).toBe('2')
    expect(fmt(0.1 + 0.2, 4)).toBe('0.3')
  })

  it('turns -0 into 0', () => {
    expect(fmt(-0)).toBe('0')
    expect(fmt(-0.0001, 2)).toBe('0')
    expect(fmt(-0.4)).toBe('0')
  })

  it('rounds to `decimals`', () => {
    expect(fmt(12.6)).toBe('13')
    expect(fmt(-3.6)).toBe('-4')
    expect(fmt(1.2345, 2)).toBe('1.23')
    expect(fmt(1.2378, 2)).toBe('1.24')
  })
})

describe('fmtPrecision', () => {
  it('rounds to significant figures, not decimals', () => {
    expect(fmtPrecision(1234.5678, 6)).toBe('1234.57')
    expect(fmtPrecision(0.000123456789, 6)).toBe('0.000123457')
    expect(fmtPrecision(250, 6)).toBe('250')
  })
})

describe('roundTo', () => {
  it('rounds to `decimals` decimals, as a number', () => {
    expect(roundTo(0.12345, 3)).toBe(0.123)
    expect(roundTo(123.45, 1)).toBe(123.5)
    expect(roundTo(0.675, 2)).toBe(0.68)
    expect(roundTo(7.6, 0)).toBe(8)
  })
})
