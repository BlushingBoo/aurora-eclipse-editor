import { expect, test } from 'vitest'
import { Editor } from '../src/editor/editor'
import { levelName, stats } from '../src/model/stats'
import { Timing } from '../src/model/tempo'

test('levels are rounded to thirds', () => {
    const cases: [number, string][] = [[10, '10'], [10.33, '10'], [10.34, '10+'], [10.66, '10+'], [10.67, '11'], [10.999, '11'], [28.5, '28+'], [0.4, '1']]
    for (const [d, name] of cases) expect(levelName(d)).toBe(name)
})

test('ticks in the middle of a hold weigh less, for the difficulty alone', () => {
    const e = new Editor()
    for (let i = 0; i < 40; i++) e.placeTap(i * 60, 1, [])
    e.placeHold({ tick: 2400, lane: 0 }, { tick: 4800, lane: 0 }, [])
    const at = (w: number) => stats(e.score, new Timing(e.score), w)
    const plain = at(0)
    expect(at(1).difficulty).toBeCloseTo(plain.difficulty)
    for (let t = 2460; t < 4800; t += 60) e.placeTick(t, 0, [])
    expect(at(0).steps).toBe(39)
    expect(at(0).difficulty).toBeCloseTo(plain.difficulty)
    expect(at(1).difficulty).toBeGreaterThan(at(0.5).difficulty)
    expect(at(0.5).difficulty).toBeGreaterThan(at(0).difficulty)
    expect(at(0.5).npm).toBe(at(1).npm)
    expect(at(0.5).hardest).toBeLessThan(at(1).hardest + 1e-9)
})
