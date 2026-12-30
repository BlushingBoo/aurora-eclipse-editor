import { expect, it } from 'vitest'
import { soundEvents } from '../src/audio/engine'
import { Draft } from '../src/editor/draft'
import { Editor } from '../src/editor/editor'
import { Timing } from '../src/model/tempo'
import { holdInTime, newScore, Note } from '../src/model/types'
import { Stage } from '../src/preview/stage'
import { readLevel } from '../src/model/read'
import { writeLevel } from '../src/model/write'

/** A hold as in "¬Ersterbend": it starts late, jumps back and ends in between. */
const score = () => {
    const d = new Draft(newScore())
    const add = (tick: number, lane: number) =>
        d.add({ kind: 'note', role: 'tap', flick: 'none', step: 'normal', hold: 0, tick, lane, layer: 0, sub: 0, shorten: 0, sfx: 0, connSfx: 0, invertSim: false, marker: 0, comment: '' }) as Note
    const [a, b, c] = [add(1920, 0), add(480, 3), add(960, 1)]
    d.addHold(a, [b], c)
    const { life, musicOffset, layers, objs, holds } = d
    return { life, musicOffset, layers, objs, holds }
}
it('keeps holds that run backwards through a round trip, and draws them in order', () => {
    const s = readLevel(writeLevel(score()))
    const [h] = s.holds.values()
    expect([h.start, ...h.mids, h.end].map((id) => s.objs.get(id)!.tick)).toEqual([1920, 480, 960])
    expect(holdInTime(s, h).map((n) => n.tick)).toEqual([480, 960, 1920])
})
it('never makes a loop that ends before it starts', () => {
    const s = score()
    const loops = soundEvents(s, new Timing(s)).filter((e) => e.until !== undefined)
    expect(loops.length).toBe(1)
    for (const e of loops) expect(e.until!).toBeGreaterThan(e.time)
})
it('plays holds that overlap as one loop', () => {
    const e = new Editor()
    e.placeHold({ tick: 0, lane: -2 }, { tick: 960, lane: -2 }, [], [])
    e.placeHold({ tick: 480, lane: 2 }, { tick: 1440, lane: 2 }, [], [])
    e.placeHold({ tick: 480, lane: 0 }, { tick: 720, lane: 0 }, [], ['conn-3'])
    e.placeHold({ tick: 1920, lane: 0 }, { tick: 2400, lane: 0 }, [], [])
    const t = new Timing(e.score)
    const loops = soundEvents(e.score, t).filter((x) => x.until !== undefined).map((x) => [x.sound, Math.round(t.toTick(x.time)), Math.round(t.toTick(x.until!))])
    expect(loops).toEqual([['connect', 0, 1440], ['connect3', 480, 720], ['connect', 1920, 2400]])
})
it('compiles them for the preview', () => {
    expect(new Stage(score()).holds[0].chain.map((n) => Math.round(n.time * 1000))).toEqual([1500, 375, 750])
})
it('keeps running backwards through edits, until a piece overtakes another', () => {
    const e = new Editor()
    e.load(score(), 'x.gz')
    const order = () => [...e.score.holds.values()].flatMap((h) => [h.start, ...h.mids, h.end].map((id) => e.score.objs.get(id)!.tick))
    const [h] = e.score.holds.values()
    e.apply([h.end], ['sfx-3'])
    expect(order()).toEqual([1920, 480, 960])
    e.edit('Move', (d) => [h.start, ...h.mids, h.end].forEach((id) => d.patch(d.note(id)!, { tick: d.note(id)!.tick + 480 })))
    expect(order()).toEqual([2400, 960, 1440])
    e.edit('Move', (d) => void d.patch(d.note(h.end)!, { tick: 4800 }))
    expect(order()).toEqual([960, 2400, 4800])
})
