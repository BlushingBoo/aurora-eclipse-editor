import { expect, it } from 'vitest'
import { Editor } from '../src/editor/editor'
import { readNumber } from '../src/ui/parse'

it('reads numbers as people type them', () => {
    expect(['-120', ' −12,5 ', '+3', '.5', '4.'].map(readNumber)).toEqual([-120, -12.5, 3, 0.5, 4])
    for (const s of ['', '-', '1-2', '12abc', '1,2,3']) expect(readNumber(s)).toBeNaN()
})
it('knows when modifiers only pick things', () => {
    const e = new Editor()
    for (const m of ['sel-add', 'sel-toggle', 'sel-remove', 'sel-group', 'sel-group-toggle', 'delete', 'reset'] as const) {
        e.setMod(m, true)
        expect(e.picking).toBe(true)
        e.setMod(m, false)
    }
    e.setMod('flick-up', true)
    expect(e.picking).toBe(false)
})
