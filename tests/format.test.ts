import { describe, expect, test } from 'vitest'
import { compose, rightLimit } from '../src/model/bake'
import { gunzip, gzip, item, num, ref } from '../src/model/entities'
import { readLevel } from '../src/model/read'
import { Timing } from '../src/model/tempo'
import { newScore, Note, Obj, OTHER_ID_BASE, Score } from '../src/model/types'
import { writeLevel } from '../src/model/write'
import { randomChart } from './randomChart'

/** Everything that must survive, without ids that are free to change. */
const content = (s: Score) => ({
    life: s.life,
    offset: Math.round(s.musicOffset * 1000) / 1000,
    layers: s.layers,
    holds: [...s.holds.values()].sort((a, b) => a.start - b.start),
    objs: [...s.objs.values()]
        .map((o) => JSON.stringify(Object.entries(o.id >= OTHER_ID_BASE ? { ...o, id: 0 } : o).sort()))
        .sort(),
})

describe('save format', () => {
    test.each([1, 2, 3, 4, 5, 6, 7, 8])('random chart %i survives a save and reopen', async (seed) => {
        const chart = randomChart(seed)
        const bytes = await gzip(JSON.stringify(writeLevel(chart)))
        expect(content(readLevel(JSON.parse(await gunzip(bytes))))).toEqual(content(chart))
    })

    test('every reference points at an entity that exists', () => {
        const { entities } = writeLevel(randomChart(9))
        const names = new Set(entities.map((e) => e.name))
        for (const e of entities) for (const d of (e.data ?? []) as { ref?: string }[]) if (d.ref) expect(names).toContain(d.ref)
        const named = entities.filter((e) => e.name).map((e) => e.name)
        expect(new Set(named).size).toBe(named.length)
        expect(entities.slice(0, 2).map((e) => e.archetype)).toEqual(['Initialization', 'Stage'])
    })

    test('every tick up to 1000 measures survives (MMW4A 5.0.2 truncates some triplets)', () => {
        const s = newScore()
        for (let i = 1; i < 3000; i++)
            s.objs.set(i, { id: i, kind: 'note', role: 'tap', flick: 'none', step: 'normal', hold: 0, tick: i * 160, lane: 0, layer: 0, sub: 0, shorten: 0, sfx: 0, connSfx: 0, invertSim: false, marker: 0, comment: '' })
        const back = readLevel(writeLevel(s))
        for (let i = 1; i < 3000; i++) expect(back.objs.get(i)!.tick).toBe(i * 160)
    })

    test('timing objects without a lane land on -6, 5 and 6', () => {
        const back = readLevel({
            bgmOffset: 0,
            entities: [
                { archetype: 'TimeSignature', data: [{ name: 'measure', value: 0 }, { name: 'numerator', value: 4 }, { name: 'denominator', value: 4 }] },
                { archetype: '#BPM_CHANGE', data: [{ name: '#BEAT', value: 0 }, { name: '#BPM', value: 120 }] },
                { archetype: 'Waypoint', waypoint_name: 'A', tick: 480, data: [] },
            ],
        })
        const lane = (k: Obj['kind']) => [...back.objs.values()].find((o) => o.kind === k)!.lane
        expect([lane('wp'), lane('sig'), lane('bpm')]).toEqual([-6, 5, 6])
    })

    test('a skip mid saves its outline lane and reopens on its own lane', () => {
        const s = newScore()
        const mk = (id: number, tick: number, lane: number, role: Note['role'], step: Note['step']) =>
            s.objs.set(id, { id, kind: 'note', role, flick: 'none', step, hold: 1, tick, lane, layer: 0, sub: 0, shorten: 0, sfx: 0, connSfx: 0, invertSim: false, marker: 0, comment: '' })
        mk(1, 0, -4, 'start', 'normal')
        mk(2, 240, 3, 'mid', 'skip')
        mk(3, 480, 4, 'end', 'normal')
        s.holds.set(1, { start: 1, mids: [2], end: 3 })
        const level = writeLevel(s)
        const mid = level.entities.find((e) => e.name === '2')!
        expect(num(mid, 'lane', 99)).toBe(0)
        expect(num(mid, 'skip', 99)).toBe(3)
        expect(readLevel(level).objs.get(2)!.lane).toBe(3)
    })

    test('refuses something that is not a chart', () => {
        expect(() => readLevel({} as never)).toThrow()
    })
})

describe('sublayer composition', () => {
    const p = (tick: number, value: number, ease = false) => ({ tick, lane: 0, value, ease })

    test('composed = parent * multiplicative + additive', () => {
        const out = compose([p(0, 2)], [p(480, 3)], [p(960, 0.5)], 30)
        expect(out.map((x) => [x.tick, x.value])).toEqual([[0, 2], [480, 6], [960, 6.5]])
    })

    test('two eases at once follow the quadratic closely', () => {
        const parent = [p(0, 0, true), p(480, 2)]
        const mult = [p(0, 1, true), p(480, 3)]
        const out = compose(parent, mult, [], 30).map((x) => ({ ...x, lane: x.order }))
        for (let t = 0; t < 480; t += 7) {
            const exact = ((2 * t) / 480) * (1 + (2 * t) / 480)
            expect(Math.abs(rightLimit(out, t) - exact)).toBeLessThan(0.01)
        }
    })
})

describe('timing', () => {
    test('converts both ways across tempo changes', () => {
        const t = new Timing(randomChart(3))
        for (let tick = 0; tick < 20000; tick += 137) expect(t.toTick(t.toSec(tick))).toBeCloseTo(tick, 4)
    })

    test('snaps inside odd measures', () => {
        const t = new Timing(randomChart(3)) // 3/4 from measure 3 on, i.e. tick 5760
        expect(t.measureToTick(4)).toBe(5760 + 1440)
        expect(t.measureAt(5760 + 1439)).toBe(3)
        expect(t.snap(5760 + 1430, 4)).toBe(5760 + 1440)
        expect(t.snap(161, 12)).toBe(160)
    })
})

test('product skips store the baked and the original distance', () => {
    const s = newScore()
    const g = { layer: 0, sub: 0, marker: 0, comment: '', width: 1 }
    s.objs.set(OTHER_ID_BASE + 5, { id: OTHER_ID_BASE + 5, kind: 'speed', tick: 0, lane: 0, speed: 3, ease: false, add: false, ...g })
    s.objs.set(OTHER_ID_BASE + 6, { id: OTHER_ID_BASE + 6, kind: 'skip', tick: 480, lane: 0, skip: 2, product: true, late: true, ...g })
    const e = writeLevel(s).entities.find((x) => x.archetype === 'TimeSkip')!
    expect([num(e, 'skip', 0), num(e, 'originalSkip', 0), num(e, 'mode', 0)]).toEqual([6, 2, 1])
    expect(ref(e, 'prevTimeScaleChange')).toBe('t0')
    expect(item(e, 'nextTimeScaleChange')).toBeUndefined()
})
