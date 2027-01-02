import { expect, test } from 'vitest'
import { Editor } from '../src/editor/editor'

test('resetting the early window leaves the rest of the note alone', () => {
    const e = new Editor()
    e.placeTap(480, 1, ['flick-up', 'win-great', 'sfx-3', 'sub'])
    const note = () => [...e.score.objs.values()].find((o) => o.kind === 'note')!
    const before = note()
    expect(before).toMatchObject({ shorten: 2, flick: 'up', sfx: 3, invertSim: true })
    e.apply([before.id], ['win-none'])
    expect(note()).toEqual({ ...before, shorten: 0 })
})

test('resetting the flick or the subtyping leaves the rest of the note alone', () => {
    const e = new Editor()
    e.placeTap(480, 1, ['flick-up', 'win-great', 'sfx-3', 'sub'])
    const note = () => [...e.score.objs.values()].find((o) => o.kind === 'note')!
    const before = note()
    e.apply([before.id], ['flick-none'])
    expect(note()).toEqual({ ...before, flick: 'none' })
    for (const step of ['hidden', 'skip'] as const) {
        e.edit('x', (d) => d.patch(d.objs.get(before.id)!, { step }))
        const now = note()
        e.apply([before.id], ['flick-none'])
        expect(note()).toEqual(now)
        e.apply([before.id], ['tick-none'])
        expect(note()).toEqual({ ...now, step: 'normal', invertSim: false })
    }
})

test('the values reset, not the subtyping one, covers what is special about modifiers, but not comments', () => {
    const e = new Editor()
    const kinds = { speed: { ease: false, add: false }, skip: { product: false, late: false }, nhider: { ease: false, mult: false } }
    for (const [tool, plain] of Object.entries(kinds)) {
        e.placeModifier(tool as 'speed', 480, 2, ['ease', 'type', 'mark'])
        const [id] = e.sel
        const before = e.score.objs.get(id)!
        expect(before).not.toMatchObject(plain)
        e.apply([id], ['tick-none'])
        expect(e.score.objs.get(id)).toEqual(before)
        e.apply([id], ['plain-none'])
        expect(e.score.objs.get(id)).toEqual({ ...before, ...plain })
    }
})
