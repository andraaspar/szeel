import { describe, expect, it } from 'vitest'
import cases from '../../../tests/easing-cases.json'
import { applyEasing, easingOf, formatEasing, KEYWORDS, LINEAR, parseEasing, PRESETS, type Easing } from './easing'

const parse = (s: string): Easing => {
  const e = parseEasing(s)
  if (typeof e === 'string') throw new Error(`${s}: ${e}`)
  return e
}

describe('parseEasing', () => {
  it('reads every keyword', () => {
    for (const k of KEYWORDS) expect(parseEasing(k.value)).toEqual(k.easing)
    expect(parseEasing('in-out')).toEqual({ kind: 'bezier', x1: 0.42, y1: 0, x2: 0.58, y2: 1 })
    expect(parseEasing('step-start')).toEqual({ kind: 'steps', n: 1, pos: 'start' })
  })

  it('reads cubic-bezier', () => {
    expect(parseEasing(' cubic-bezier( 0.1 , -2, 1, 3e0 ) ')).toEqual({ kind: 'bezier', x1: 0.1, y1: -2, x2: 1, y2: 3 })
  })

  it('rejects cubic-bezier with the wrong number of arguments', () => {
    expect(parseEasing('cubic-bezier(0, 0, 1)')).toBe('`cubic-bezier` takes 4 numbers, not 3')
    expect(parseEasing('cubic-bezier(0, 0, 1, 1, 1)')).toBe('`cubic-bezier` takes 4 numbers, not 5')
  })

  it('rejects cubic-bezier with x out of range', () => {
    expect(parseEasing('cubic-bezier(1.01, 0, 0, 1)')).toBe('the x values of `cubic-bezier` must be from 0 to 1')
    expect(parseEasing('cubic-bezier(0, 0, -0.5, 1)')).toBe('the x values of `cubic-bezier` must be from 0 to 1')
    expect(parseEasing('cubic-bezier(0, -5, 1, 5)')).not.toBeTypeOf('string')
  })

  it('rejects arguments that are not decimal numbers', () => {
    expect(parseEasing('cubic-bezier(0, a, 1, 1)')).toBe('`a` is not a number')
    expect(parseEasing('cubic-bezier(0b1, 0, 1, 1)')).toBe('`0b1` is not a number')
  })

  it('reads steps with each position', () => {
    expect(parseEasing('steps(4)')).toEqual({ kind: 'steps', n: 4, pos: 'end' })
    expect(parseEasing('steps(4, jump-end)')).toEqual({ kind: 'steps', n: 4, pos: 'end' })
    expect(parseEasing('steps(4, end)')).toEqual({ kind: 'steps', n: 4, pos: 'end' })
    expect(parseEasing('steps(4, jump-start)')).toEqual({ kind: 'steps', n: 4, pos: 'start' })
    expect(parseEasing('steps(4, start)')).toEqual({ kind: 'steps', n: 4, pos: 'start' })
    expect(parseEasing('steps(4, jump-none)')).toEqual({ kind: 'steps', n: 4, pos: 'none' })
    expect(parseEasing('steps(4, jump-both)')).toEqual({ kind: 'steps', n: 4, pos: 'both' })
  })

  it('rejects bad steps', () => {
    expect(parseEasing('steps(0)')).toBe('`0` is not a positive whole number')
    expect(parseEasing('steps(1.5)')).toBe('`1.5` is not a positive whole number')
    expect(parseEasing('steps(1, jump-none)')).toBe('`steps` with `jump-none` needs at least 2 steps')
    expect(parseEasing('steps(2, up)')).toBe(
      'unknown step position `up`; expected jump-start, jump-end, jump-none, jump-both, start or end',
    )
    expect(parseEasing('steps(2, end, 1)')).toBe('`steps` takes a count and an optional position')
  })

  it('rejects a missing `)` and unknown names', () => {
    expect(parseEasing('steps(2')).toBe('missing `)`')
    expect(parseEasing('bounce')).toBe('unknown easing function `bounce`')
    expect(parseEasing('linear')).toBe('unknown easing function `linear`')
    expect(parseEasing('ease(1)')).toBe('unknown easing function `ease(1)`')
  })
})

describe('easingOf', () => {
  it('is linear for no value, null for an invalid one', () => {
    expect(easingOf(null)).toEqual(LINEAR)
    expect(easingOf('in')).toEqual(parse('in'))
    expect(easingOf('nope')).toBe(null)
  })
})

describe('formatEasing', () => {
  it('round-trips through parseEasing', () => {
    for (const s of ['no', 'yes', 'in-out', 'cubic-bezier(0.1, -0.5, 0.9, 1.5)', 'steps(3)', 'steps(3, jump-none)', 'steps(2, jump-both)']) {
      expect(formatEasing(parse(s))).toBe(s)
      expect(parse(formatEasing(parse(s)))).toEqual(parse(s))
    }
  })

  it('writes keywords where there is one', () => {
    expect(formatEasing(parse('cubic-bezier(0.42, 0, 0.58, 1)'))).toBe('in-out')
    expect(formatEasing(parse('cubic-bezier(0.25, 0.1, 0.25, 1)'))).toBe('yes')
    expect(formatEasing(parse('steps(1, start)'))).toBe('step-start')
    expect(formatEasing(parse('steps(1)'))).toBe('step-end')
    expect(formatEasing(LINEAR)).toBe('no')
    expect(formatEasing({ kind: 'bezier', x1: 0.42004, y1: 0, x2: 0.58, y2: 1 })).toBe('in-out')
  })

  it('writes positions as jump-*, leaving out the default', () => {
    expect(formatEasing(parse('steps(4, end)'))).toBe('steps(4)')
    expect(formatEasing(parse('steps(4, start)'))).toBe('steps(4, jump-start)')
  })

  it('rounds numbers to 3 decimals', () => {
    expect(formatEasing({ kind: 'bezier', x1: 0.12345, y1: -0.00001, x2: 0.5, y2: 1.23456 })).toBe(
      'cubic-bezier(0.123, 0, 0.5, 1.235)',
    )
  })
})

describe('applyEasing', () => {
  it('keeps the endpoints of curves', () => {
    for (const s of ['no', 'yes', 'in', 'out', 'in-out', 'cubic-bezier(0.3, -1, 0.7, 2)']) {
      expect(applyEasing(parse(s), 0)).toBe(0)
      expect(applyEasing(parse(s), 1)).toBe(1)
    }
  })

  it('has in-out pass through the middle', () => {
    expect(applyEasing(parse('in-out'), 0.5)).toBeCloseTo(0.5, 6)
  })

  it('clamps an overshooting curve to [0, 1]', () => {
    const e = parse('cubic-bezier(0.3, -1, 0.7, 2)')
    for (let i = 0; i <= 100; i++) {
      const v = applyEasing(e, i / 100)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(1)
    }
  })

  it('jumps where steps say', () => {
    const end = parse('steps(4)')
    expect([0, 0.2499, 0.25, 0.7499, 0.75, 1].map((x) => applyEasing(end, x))).toEqual([0, 0, 0.25, 0.5, 0.75, 1])
    const start = parse('steps(4, jump-start)')
    expect([0, 0.2499, 0.25, 0.75, 1].map((x) => applyEasing(start, x))).toEqual([0.25, 0.25, 0.5, 1, 1])
    const none = parse('steps(3, jump-none)')
    expect([0, 0.3, 0.34, 0.67, 1].map((x) => applyEasing(none, x))).toEqual([0, 0, 0.5, 1, 1])
    const both = parse('steps(3, jump-both)')
    expect([0, 0.34, 0.67, 1].map((x) => applyEasing(both, x))).toEqual([0.25, 0.5, 0.75, 1])
  })
})

describe('cases shared with src/easing.rs', () => {
  for (const c of cases as { input: string; error?: string; samples?: [number, number][] }[]) {
    it(JSON.stringify(c.input), () => {
      const e = parseEasing(c.input)
      if (c.error !== undefined) {
        expect(e).toBe(c.error)
        return
      }
      expect(e).not.toBeTypeOf('string')
      for (const [x, y] of c.samples!) expect(Math.abs(applyEasing(e as Easing, x) - y)).toBeLessThan(1e-4)
    })
  }
})

describe('PRESETS', () => {
  it('offers every keyword', () => {
    const values = PRESETS.map((p) => p.value)
    for (const k of KEYWORDS) expect(values).toContain(k.value)
  })

  it('has unique ids, and values that read as their easings', () => {
    expect(new Set(PRESETS.map((p) => p.id)).size).toBe(PRESETS.length)
    for (const p of PRESETS) expect(parseEasing(p.value)).toEqual(p.easing)
  })
})
