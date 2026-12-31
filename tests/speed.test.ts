import { expect, test } from 'vitest'
import { partToSpeed, speedToPart } from '../src/ui/speed'

test('every speed is in reach and none holds on to the slider', () => {
    for (let v = 25; v <= 200; v += 5) expect(partToSpeed(speedToPart(v / 100))).toBe(v / 100)
    const at = Array.from({ length: 3501 }, (_, i) => partToSpeed(i / 3500))
    expect(at).toEqual([...at].sort((a, b) => a - b))
    const share = (v: number) => at.filter((x) => x === v).length
    for (let v = 30; v <= 195; v += 5) expect(Math.abs(share(v / 100) - 100)).toBeLessThanOrEqual(1)
})
