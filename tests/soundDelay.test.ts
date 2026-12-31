import { expect, test } from 'vitest'
import { delayFromTaps } from '../src/audio/delay'

test('taps along to the clicks give the delay, whichever click they were for', () => {
    const shaky = [0.02, -0.03, 0.01, 0, -0.01, 0.03, -0.02, 0]
    for (const delay of [-0.1, 0, 0.18, 0.35, 0.5]) {
        const found = delayFromTaps(shaky.map((s, i) => i * 0.9 + delay + s))!
        expect(Math.abs(found - delay * 1000)).toBeLessThanOrEqual(10)
    }
    // One missed beat or slip does not matter, tapping at random does
    expect(delayFromTaps([0.2, 1.11, 1.99, 3.3, 3.81, 4.7, 5.59, 6.5])).toBeCloseTo(200, -1.5)
    expect(delayFromTaps([0, 1.1, 2.2, 3.3, 4.4, 5.5, 6.6, 7.7])).toBeUndefined()
    expect(delayFromTaps([])).toBeUndefined()
})
