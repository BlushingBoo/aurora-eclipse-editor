import { expect, it } from 'vitest'
import { spread } from '../src/timeline/view'

it('keeps the labels of the map apart', () => {
    expect(spread([90, 50, 10], 10, 5, 95)).toEqual([90, 50, 10])
    expect(spread([95, 94, 93], 10, 5, 95)).toEqual([95, 85, 75])
    expect(spread([7, 6, 5], 10, 5, 95)).toEqual([25, 15, 5])
    const many = Array.from({ length: 40 }, (_, i) => 95 - i * 2)
    const got = spread(many, 10, 5, 95, 13)
    const shown = got.filter((v): v is number => v !== undefined)
    expect(got[13]).toBeDefined()
    expect(shown.length).toBe(10)
    shown.forEach((v, i) => expect(v >= 5 && v <= 95 && (!i || shown[i - 1] - v >= 10 - 1e-6)).toBe(true))
})
