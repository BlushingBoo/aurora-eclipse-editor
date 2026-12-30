import { expect, test } from 'vitest'
import { partToSpeed, speedToPart } from '../src/ui/speed'

test('normal speed holds on to the slider and every other speed stays in reach', () => {
    for (let v = 25; v <= 200; v += 5) expect(partToSpeed(speedToPart(v / 100))).toBe(v / 100)
    const at = Array.from({ length: 1001 }, (_, i) => partToSpeed(i / 1000))
    expect(at).toEqual([...at].sort((a, b) => a - b))
    const share = (v: number) => at.filter((x) => x === v).length
    expect(share(1)).toBeGreaterThan(share(0.95) * 5)
    expect(share(1)).toBeGreaterThan(share(1.05) * 5)
})
