import { expect, test } from 'vitest'
import { Entity, LevelData } from '../src/model/entities'
import { fromOldEditor, isOldEditor } from '../src/model/oldEditor'
import { readLevel } from '../src/model/read'
import { Note } from '../src/model/types'
import { writeLevel } from '../src/model/write'

const v = (name: string, value: number) => ({ name, value })
const r = (name: string, ref: string) => ({ name, ref })
type N = [beat: number, lane: number, type?: 'anchor' | 'left' | 'right' | 'up' | 'down']

/** Writes slides the way the old editor did: names only where needed, counted in hexadecimal or decimal. */
const old = (slides: { group: number; notes: N[] }[], radix: 16 | 10, from = 0): LevelData => {
    let id = from
    const name = () => (id++).toString(radix)
    const groups: Entity[] = [{ archetype: 'TimeScaleGroup', data: [] }, { archetype: 'TimeScaleGroup', data: [] }]
    const speeds = groups.map((g, i): Entity => {
        g.name = radix === 16 ? name() : 'g' + ['default', 'slow'][i]
        const e: Entity = { archetype: 'TimeScaleChange', name: (radix === 16 ? '' : 't') + name(), data: [r('group', g.name), v('#BEAT', i), v('#TIMESCALE', 1 + i)] }
        g.data!.push(r('head', e.name!) as never)
        return e
    })
    const out: Entity[] = []
    for (const { group, notes } of slides) {
        const es = notes.map(([beat, lane, type], i): Entity => {
            const flick = ['left', 'right', 'up', 'down'].indexOf(type ?? '')
            const [first, last] = [i === 0, i === notes.length - 1]
            return {
                archetype: type === 'anchor' ? 'IgnoredNote' : flick >= 0 ? 'FlickNote' : !first ? 'HoldTickNote' : last ? 'TapNote' : 'HoldStartNote',
                ...(notes.length > 1 ? { name: name() } : {}),
                data: [r('group', groups[group].name!), v('#BEAT', beat), v('lane', lane), v('isAttached', 0), v('connectorEase', 0), ...(flick >= 0 ? [v('direction', flick)] : [])],
            }
        })
        out.push(...es)
        let prev: Entity | undefined
        es.slice(1).forEach((tail, i) => {
            const c: Entity = { archetype: 'HoldConnector', data: [r('head', es[i].name!), r('tail', tail.name!)] }
            if (prev) {
                c.data!.push(r('prev', (prev.name ??= name())) as never)
                prev.data!.push(r('next', (c.name ??= name())) as never)
            }
            out.push((prev = c))
        })
    }
    return {
        bgmOffset: -0.05,
        entities: [
            { archetype: 'Initialization', data: [v('life', 27)] },
            { archetype: 'Waypoint', data: [v('#BEAT', 35)], wp_name: 'Part 2' },
            { archetype: '#BPM_CHANGE', data: [v('#BEAT', 0), v('#BPM', 80)] },
            ...groups, ...speeds, ...out,
        ],
    }
}
const slides: { group: number; notes: N[] }[] = [
    { group: 0, notes: [[4, -3]] },
    { group: 1, notes: [[4, 3, 'up']] },
    ...Array.from({ length: 40 }, (_, i): { group: number; notes: N[] } => ({
        group: i % 2,
        notes: [[8 + i, -4], [8.5 + i, -2.5, 'anchor'], [9 + i, 0], [10 + i, 2, i % 3 ? 'left' : undefined]],
    })),
    { group: 0, notes: [[60, 0, 'anchor'], [61, 1, 'anchor']] },
]

for (const radix of [16, 10] as const)
    test(`charts of the old web editor keep every note and hold (names in base ${radix})`, () => {
        const level = old(slides, radix, 0x4bd)
        expect(isOldEditor(level)).toBe(true)
        const s = readLevel(fromOldEditor(level))
        const notes = [...s.objs.values()].filter((o): o is Note => o.kind === 'note')
        const lane = (id: number) => {
            const n = s.objs.get(id) as Note
            return [n.tick / 480, n.lane, ...(n.step === 'hidden' ? ['anchor'] : n.flick !== 'none' ? [n.flick] : [])]
        }
        const plain = (n: N) => n.filter((x) => x !== undefined)
        expect([...s.holds.values()].map((h) => [h.start, ...h.mids, h.end].map(lane))).toEqual(slides.filter((x) => x.notes.length > 1).map((x) => x.notes.map(plain)))
        expect(notes.filter((n) => !n.hold).map((n) => lane(n.id))).toEqual(slides.filter((x) => x.notes.length === 1).map((x) => plain(x.notes[0])))
        expect(notes.length).toBe(slides.flatMap((x) => x.notes).length)
        for (const [i, h] of [...s.holds.values()].entries()) expect((s.objs.get(h.start) as Note).layer).toBe(slides.filter((x) => x.notes.length > 1)[i].group)
        expect(s.layers.map((l) => l.name)).toEqual(['default', radix === 16 ? '#1' : 'slow'])
        expect([...s.objs.values()].filter((o) => o.kind === 'speed').map((o) => [o.layer, o.tick, 'speed' in o && o.speed])).toEqual([[0, 0, 1], [1, 480, 2]])
        expect([...s.objs.values()].filter((o) => o.kind === 'wp').map((o) => [o.tick, 'name' in o && o.name])).toEqual([[35 * 480, 'Part 2']])
        expect([s.life, s.musicOffset]).toEqual([27, 50])
        // From then on it is a chart like any other
        const again = writeLevel(s)
        expect(isOldEditor(again)).toBe(false)
        expect(readLevel(again).holds.size).toBe(s.holds.size)
    })
test('charts of today are not mistaken for old ones', () => {
    expect(isOldEditor(writeLevel(readLevel(fromOldEditor(old(slides, 16)))))).toBe(false)
    expect(isOldEditor({ bgmOffset: 0, entities: [{ archetype: 'TapNote', name: '1', data: [r('group', 'gdefault'), v('#BEAT', 1), v('lane', 0)] }] })).toBe(false)
    expect(isOldEditor({ bgmOffset: 0, entities: [] })).toBe(false)
})
test('sideways jumps of old holds keep their direction', () => {
    const jump: N[] = [[1, 0], [2, 4], [2, 3, 'anchor'], [3, 1, 'anchor'], [3, -1], [4, 2, 'anchor'], [4, 3, 'anchor'], [5, 0]]
    const s = readLevel(fromOldEditor(old([{ group: 0, notes: jump }], 16)))
    const h = [...s.holds.values()][0]
    const chain = [h.start, ...h.mids, h.end].map((id) => s.objs.get(id) as Note)
    expect(chain.map((n) => n.lane)).toEqual(jump.map((n) => n[1]))
    expect(chain.map((n) => n.tick)).toEqual([480, 960, 961, 1439, 1440, 1920, 1920, 2400])
})
