import { describe, expect, it } from 'vitest'
import { gradientEaseKey, nodeKey, parseEaseKey, parseNodeKey, parseStopKey, stopEaseKey, stopKey } from './keys'

describe('keys', () => {
  it('round-trips node and stop keys', () => {
    expect(parseNodeKey(nodeKey(3, 7))).toEqual([3, 7])
    expect(parseNodeKey(nodeKey(0, 0))).toEqual([0, 0])
    expect(parseStopKey(stopKey(1, 12))).toEqual([1, 12])
    expect(nodeKey(1, 2)).not.toBe(nodeKey(12, 0))
  })

  it('round-trips easing keys', () => {
    expect(parseEaseKey(gradientEaseKey(2))).toEqual([2, null])
    expect(parseEaseKey(stopEaseKey(2, 5))).toEqual([2, 5])
    expect(parseEaseKey(stopEaseKey(0, 0))).toEqual([0, 0])
    expect(gradientEaseKey(1)).not.toBe(stopEaseKey(1, 0))
  })
})
