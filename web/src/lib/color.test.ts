import { describe, expect, it } from 'vitest'
import { css, cusp, inGamut, lerpOklch, maxChroma, rgb8 } from './color'

const HUES = [0, 30, 90, 145, 200, 265, 330]

describe('rgb8', () => {
  it('gives white and black', () => {
    expect(rgb8(1, 0, 0)).toEqual([255, 255, 255])
    expect(rgb8(0, 0, 0)).toEqual([0, 0, 0])
  })

  it('gives grey for no chroma', () => {
    const [r, g, b] = rgb8(0.5, 0, 123)
    expect(r).toBe(g)
    expect(g).toBe(b)
  })

  it('clips colours outside the gamut', () => {
    for (const v of rgb8(0.7, 0.4, 145)) {
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(255)
    }
  })
})

describe('maxChroma and inGamut', () => {
  it('finds the edge of the gamut', () => {
    for (const h of HUES) {
      for (const l of [0.2, 0.5, 0.8]) {
        const c = maxChroma(l, h)
        expect(c).toBeGreaterThan(0)
        expect(inGamut(l, c, h)).toBe(true)
        expect(inGamut(l, c + 0.01, h)).toBe(false)
      }
    }
  })

  it('has no chroma at black and white', () => {
    expect(maxChroma(0, 30)).toBe(0)
    expect(maxChroma(1, 30)).toBe(0)
  })
})

describe('cusp', () => {
  it('lies within the gamut, more colourful than lightnesses around it', () => {
    for (const h of HUES) {
      const { l, c } = cusp(h)
      expect(l).toBeGreaterThan(0)
      expect(l).toBeLessThan(1)
      expect(inGamut(l, c, h)).toBe(true)
      expect(c).toBeGreaterThanOrEqual(maxChroma(l - 0.05, h))
      expect(c).toBeGreaterThanOrEqual(maxChroma(l + 0.05, h))
    }
  })
})

describe('css', () => {
  it('writes oklch() with alpha', () => {
    expect(css(0.5, 0.1, 30)).toBe('oklch(0.5 0.1 30 / 1)')
    expect(css(0.7, 0.15, 200, 0.25)).toBe('oklch(0.7 0.15 200 / 0.25)')
  })
})

describe('lerpOklch', () => {
  const close = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 9))

  it('takes the shorter way round the hue circle', () => {
    close(lerpOklch([0.5, 0.1, 350, 1], [0.5, 0.1, 10, 1], 0.5), [0.5, 0.1, 0, 1])
    close(lerpOklch([0.5, 0.1, 350, 1], [0.5, 0.1, 10, 1], 0.25), [0.5, 0.1, 355, 1])
    close(lerpOklch([0.5, 0.1, 10, 1], [0.5, 0.1, 350, 1], 0.75), [0.5, 0.1, 355, 1])
    close(lerpOklch([0.5, 0.1, 10, 1], [0.5, 0.1, 100, 1], 0.5), [0.5, 0.1, 55, 1])
  })

  it('keeps the ends', () => {
    close(lerpOklch([0.2, 0.1, 30, 1], [0.8, 0.2, 90, 0.5], 0), [0.2, 0.1, 30, 1])
    close(lerpOklch([0.2, 0.1, 30, 1], [0.8, 0.2, 90, 0.5], 1), [0.8, 0.2, 90, 0.5])
  })

  it('takes a missing hue from the other colour', () => {
    close(lerpOklch([1, 0, 0, 1], [0.5, 0.2, 140, 1], 0.5), [0.75, 0.1, 140, 1])
    close(lerpOklch([0.5, 0.2, 140, 1], [0, 0, 0, 1], 0.5), [0.25, 0.1, 140, 1])
  })

  it('premultiplies by alpha', () => {
    close(lerpOklch([0.2, 0.1, 30, 1], [0.8, 0.3, 30, 0], 0.5), [0.2, 0.1, 30, 0.5])
    expect(lerpOklch([0.2, 0.1, 30, 0], [0.8, 0.3, 30, 0], 0.5)).toEqual([0, 0, 0, 0])
  })
})
