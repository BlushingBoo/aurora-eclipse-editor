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

test('resetting the flick or the tick leaves the rest of the note alone', () => {
    const e = new Editor()
    e.placeTap(480, 1, ['flick-up', 'win-great', 'sfx-3', 'sub'])
    const note = () => [...e.score.objs.values()].find((o) => o.kind === 'note')!
    const before = note()
    e.apply([before.id], ['tick-none'])
    expect(note()).toEqual(before)
    e.apply([before.id], ['flick-none'])
    expect(note()).toEqual({ ...before, flick: 'none' })
    for (const step of ['hidden', 'skip'] as const) {
        e.edit('x', (d) => d.patch(d.objs.get(before.id)!, { step }))
        const now = note()
        e.apply([before.id], ['flick-none'])
        expect(note()).toEqual(now)
        e.apply([before.id], ['tick-none'])
        expect(note()).toEqual({ ...now, step: 'normal' })
    }
})
