import { afterEach, expect, test } from 'vitest'
import { Editor } from '../src/editor/editor'
import type { Note } from '../src/model/types'
import { settings } from '../src/store/settings'

afterEach(() => void Object.assign(settings, { laneExtension: 2, selectPlaced: true }))

test('every lane extension adds a whole lane on each side', () => {
    const e = new Editor()
    const lanes = [2, 3, 4].map((n) => ((settings.laneExtension = n), e.maxLane))
    expect(lanes).toEqual([6, 7, 8])
})

test('the field is as wide as the chart needs, for as long as it does', () => {
    const e = new Editor()
    e.placeTap(480, 3)
    const [id] = e.sel
    const at = (lane: number) => (e.edit('x', (d) => d.patch(d.objs.get(id)!, { lane })), e.maxLane)
    expect([6.5, -7, 7.5, -8, 40, 5].map(at)).toEqual([7, 7, 8, 8, 8, 6])
    e.undo()
    e.undo()
    expect(e.maxLane).toBe(8)
    // Not in the middle of a drag
    e.show(e.moved(e.score, new Set([id]), id, 0, 8))
    expect((e.score.objs.get(id) as Note).lane).toBe(0)
    expect(e.maxLane).toBe(8)
})

test('what was just placed is what is selected', () => {
    const e = new Editor()
    const sel = () => [...e.sel].map((id) => e.score.objs.get(id) as Note).map((o) => [o.tick, o.role])
    e.placeTap(480, 0)
    expect(sel()).toEqual([[480, 'tap']])
    e.placeHold({ tick: 1920, lane: 1 }, { tick: 960, lane: 0 }, [])
    expect(sel()).toEqual([[960, 'start']])
    expect(e.placeTick(1440, 0)).toBe(true)
    expect(sel()).toEqual([[1440, 'mid']])
    e.selectAll()
    e.copy()
    e.startPaste()
    e.confirmPaste(4800, 0)
    expect(e.sel.size).toBe(4)
    expect(Math.min(...sel().map(([tick]) => tick as number))).toBe(4800)
})

test('placed notes leave the selection alone if that is preferred', () => {
    settings.selectPlaced = false
    const e = new Editor()
    e.placeTap(480, 0)
    expect(e.sel.size).toBe(0)
    e.selectAll()
    const before = [...e.sel]
    e.placeHold({ tick: 960, lane: 0 }, { tick: 1920, lane: 1 }, [])
    e.placeTick(1440, 0)
    expect([...e.sel]).toEqual(before)
})
