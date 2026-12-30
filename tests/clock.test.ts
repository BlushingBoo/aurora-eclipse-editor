import { expect, test } from 'vitest'
import { SteadyClock } from '../src/audio/clock'

test('turns an audio clock that jumps into even steps without drifting off', () => {
    for (const rate of [1, 0.5, 2]) {
        const c = new SteadyClock()
        const times: number[] = []
        const buffer = 0.02
        for (let i = 0; i < 1200; i++) {
            const real = i / 120
            times.push(c.read(real * 1000, 5 + Math.floor(real / buffer) * buffer * rate, rate))
        }
        const steps = times.slice(240).map((t, i, a) => (i ? t - a[i - 1] : rate / 120)).map((d) => (d * 120) / rate)
        expect(Math.min(...steps)).toBeGreaterThan(0.9)
        expect(Math.max(...steps)).toBeLessThan(1.1)
        times.forEach((t, i) => expect(Math.abs(t - 5 - (i / 120) * rate)).toBeLessThan(buffer * rate + 1e-9))
    }
})
test('follows a real jump at once and never runs backwards for a small one', () => {
    const c = new SteadyClock()
    c.read(0, 1, 1)
    expect(c.read(10, 9, 1)).toBe(9)
    expect(c.read(20, 8.99, 1)).toBeGreaterThanOrEqual(9)
    expect(c.read(30, 2, 1)).toBe(2)
})
