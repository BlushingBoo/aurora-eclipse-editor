import { beforeEach, describe, expect, test } from 'vitest'
import { Editor } from '../src/editor/editor'
import { isGrouped, Note, ofKind, SpeedChange } from '../src/model/types'
import { readLevel } from '../src/model/read'
import { writeLevel } from '../src/model/write'
import { settings } from '../src/store/settings'

let e: Editor
const notes = () => ofKind(e.score, 'note').sort((a, b) => a.tick - b.tick || a.lane - b.lane)
const hold = (mids = 2) => {
    e.placeHold({ tick: 0, lane: 0 }, { tick: 960, lane: 2 }, [])
    for (let i = 1; i <= mids; i++) e.placeTick(i * 240, 1)
}
beforeEach(() => {
    e = new Editor()
    settings.division = 16
    settings.snapMode = 'absolute'
    settings.sublanesChoice = 'on'
})

describe('placing', () => {
    test('a tap with a held modifier becomes a flick, and undo removes it', () => {
        e.placeTap(480, 1, ['flick-up', 'win-great'])
        expect(notes()[0]).toMatchObject({ tick: 480, lane: 1, flick: 'up', shorten: 2 })
        e.undo()
        expect(notes()).toHaveLength(0)
        e.redo()
        expect(notes()).toHaveLength(1)
    })
    test('nothing is stacked on the same spot of one layer', () => {
        e.placeTap(480, 1)
        e.placeTap(480, 1)
        expect(notes()).toHaveLength(1)
        e.addLayer('two')
        e.setLayer(1)
        e.placeTap(480, 1)
        expect(notes()).toHaveLength(2)
    })
    test('a hold drawn upside down still starts at the bottom', () => {
        e.placeHold({ tick: 960, lane: 2 }, { tick: 0, lane: 0 }, ['flick-left'], [])
        const [a, b] = notes()
        expect([a.role, b.role, a.flick, b.flick]).toEqual(['start', 'end', 'none', 'left'])
    })
    test('ticks join the hold they are on, or extend the one below', () => {
        hold(1)
        e.placeTick(1200, 2)
        expect(notes().map((n) => n.role)).toEqual(['start', 'mid', 'mid', 'end'])
    })
    test('Good is refused on plain ticks, hidden clears the flick', () => {
        hold(1)
        const mid = notes()[1].id
        e.apply([mid], ['win-good'])
        expect(notes()[1].shorten).toBe(0)
        e.apply([mid], ['flick-up'])
        e.apply([mid], ['win-good'])
        expect(notes()[1].shorten).toBe(3)
        e.apply([mid], ['hidden'])
        expect(notes()[1]).toMatchObject({ step: 'hidden', flick: 'none', shorten: 0 })
    })
})

describe('holds', () => {
    test('deleting the end promotes the last tick, deleting the start removes the hold', () => {
        hold(2)
        e.apply([notes()[3].id], ['delete'])
        expect(notes().map((n) => n.role)).toEqual(['start', 'mid', 'end'])
        e.apply([notes()[0].id], ['delete'])
        expect(e.score.objs.size).toBe(2)
        expect(e.score.holds.size).toBe(0)
    })
    test('dragging the start past the end re-links the hold, and it still saves', () => {
        hold(1)
        const start = notes()[0].id
        e.commit('Move', e.score, e.moved(e.score, new Set([start]), start, 1920, 0))
        const n = notes()
        expect(n.map((x) => x.role)).toEqual(['start', 'mid', 'end'])
        expect(new Set(n.map((x) => x.hold))).toEqual(new Set([n[0].id]))
        expect(readLevel(writeLevel(e.score)).holds).toEqual(e.score.holds)
    })
    test('skips stay inside their hold, whichever piece is dragged', () => {
        hold(2)
        const [start, skip, , end] = notes().map((n) => n.id)
        e.apply([skip], ['skip'])
        const drag = (id: number, by: number) => {
            const s = e.moved(e.score, new Set([id]), id, by, 0)
            const [h] = s.holds.values()
            expect([h.start, h.end]).toEqual([start, end])
            return (s.objs.get(skip) as Note).tick
        }
        expect(drag(skip, 4800)).toBe(960)
        expect(drag(skip, 120)).toBe(360)
        expect(drag(start, 360)).toBe(360)
        e.placeTap(4800, 0)
        e.commit('Move', e.score, e.moved(e.score, new Set([start, skip, notes()[2].id, end]), start, 1920, 0))
        expect(drag(skip, -9999)).toBe(1920)
        expect(readLevel(writeLevel(e.score)).holds).toEqual(e.score.holds)
    })
})

describe('sublayers', () => {
    const group = () => {
        e.placeTap(0, 0)
        e.placeTap(480, 1)
        e.placeModifier('speed', 0, 5)
        e.selectAll()
        expect(e.group()).toBe(true)
    }
    test('need a note and a modifier', () => {
        e.placeTap(0, 0)
        e.selectAll()
        expect(e.canGroup).toBe(false)
    })
    test('deleting a part dissolves the rest', () => {
        group()
        e.apply([notes()[0].id], ['delete'])
        expect([...e.score.objs.values()].filter((o) => isGrouped(o) && o.sub)).toHaveLength(0)
    })
    test('stay together when copied whole, with an id of their own', () => {
        group()
        e.copy()
        e.startPaste()
        e.confirmPaste(1920, 0)
        const subs = [...e.score.objs.values()].filter(isGrouped).map((o) => o.sub)
        expect(subs.sort()).toEqual([1, 1, 1, 2, 2, 2])
    })
})

describe('selection actions', () => {
    test('flip turns around the selection, mirror around the center', () => {
        e.placeTap(0, 1, ['flick-left'])
        e.placeTap(0, 3)
        e.selectAll()
        e.flip()
        expect(notes().map((n) => [n.lane, n.flick])).toEqual([[1, 'none'], [3, 'right']])
        e.mirror()
        expect(notes().map((n) => [n.lane, n.flick])).toEqual([[-3, 'left'], [-1, 'none']])
    })
    test('moving stops at the edge of the field and at tick 0', () => {
        e.placeTap(480, -1)
        e.placeTap(480, 5)
        e.selectAll()
        const ids = e.sel
        const s = e.moved(e.score, ids, [...ids][0], -9999, 9)
        expect(ofKind(s, 'note').map((n) => [n.tick, n.lane])).toEqual([[0, 0], [0, 6]])
    })
    test('without sublanes, a half-lane note keeps its half', () => {
        e.placeTap(480, 0.5)
        settings.sublanesChoice = 'off'
        const id = notes()[0].id
        expect((e.moved(e.score, new Set([id]), id, 0, 1.2).objs.get(id) as Note).lane).toBe(1.5)
    })
    test('value steps change modifiers', () => {
        e.placeModifier('speed', 0, 5)
        const [id] = e.sel
        e.apply([id], ['big+', 'small-', 'ease'])
        expect(e.score.objs.get(id) as SpeedChange).toMatchObject({ speed: 1.9, ease: true })
    })
    test('moving part of a sublayer to another layer dissolves it', () => {
        e.placeTap(0, 0)
        e.placeModifier('speed', 0, 5)
        e.selectAll()
        e.group()
        e.addLayer('b')
        e.select([notes()[0].id])
        e.moveToLayer(1)
        expect(notes()[0]).toMatchObject({ layer: 1, sub: 0 })
    })
})

describe('tempo tools', () => {
    test('doubling a tempo keeps every note at its time', () => {
        for (const t of [240, 480, 3000]) e.placeTap(t, 0)
        const before = notes().map((n) => e.timing.toSec(n.tick))
        e.scaleBpm(ofKind(e.score, 'bpm')[0].id, 2)
        expect(notes().map((n) => e.timing.toSec(n.tick))).toEqual(before)
        expect(ofKind(e.score, 'bpm')[0].bpm).toBe(320)
    })
    test('an estimated tempo keeps the time of what follows', () => {
        e.placeTap(0, 0)
        e.placeTap(1000, 0)
        e.placeTap(1480, 0)
        const before = e.timing.toSec(1480)
        e.applyBpm(0, 1000, 2)
        expect(notes().map((n) => n.tick)).toEqual([0, 960, 1440])
        expect(e.timing.toSec(1440)).toBeCloseTo(before, 6)
    })
    test('time signatures follow when an earlier one changes', () => {
        const id = e.placeTiming('sig', 1920 * 4 + 5, 5)
        const first = ofKind(e.score, 'sig').find((s) => s.measure === 0)!
        e.edit('x', (d) => d.patch(first, { num: 3 }))
        expect(e.score.objs.get(id)!.tick).toBe(1440 * 4)
    })
})

describe('default sounds', () => {
    const none = { tap: 0, flick: 0, hold: 0, tick: 0, conn: 0 } as const
    beforeEach(() => {
        settings.sfxDefaults = { tap: 2, flick: 3, hold: 4, tick: 1, conn: 2 }
        return () => void (settings.sfxDefaults = { ...none })
    })
    const sounds = () => ofKind(e.score, 'note').sort((a, b) => a.tick - b.tick).map((n) => [n.sfx, n.connSfx])
    test('go on new notes by kind', () => {
        e.placeTap(0, 0, [])
        e.placeTap(10, 0, ['flick-up'])
        e.placeTap(20, 0, ['sfx-4'])
        e.placeTap(30, 0, ['sfx-0', 'flick-left'])
        expect(sounds()).toEqual([[2, 0], [3, 0], [4, 0], [3, 0]])
    })
    test('go on holds, their ticks and connectors', () => {
        e.placeHold({ tick: 0, lane: 0 }, { tick: 960, lane: 0 }, [], ['flick-up'])
        e.placeTick(240, 0, [])
        e.placeTick(480, 0, ['hidden', 'conn-3'])
        expect(sounds()).toEqual([[4, 0], [1, 2], [0, 3], [3, 2]])
    })
    test('come back with the Default modifiers', () => {
        e.placeHold({ tick: 0, lane: 0 }, { tick: 960, lane: 0 }, ['sfx-1'], ['sfx-3', 'conn-4'])
        const ids = [...e.score.objs.values()].filter((o) => o.kind === 'note').map((o) => o.id)
        expect(sounds()).toEqual([[1, 0], [3, 4]])
        e.apply(ids, ['sfx-0'])
        expect(sounds()).toEqual([[4, 0], [1, 2]])
    })
})
