import { describe, expect, it } from 'vitest'
import { Editor, Tool } from '../src/editor/editor'
import type { Mod } from '../src/editor/mods'
import { applyChange, diff, pack, unpack } from '../src/live/change'
import { Entry, LiveDoc } from '../src/live/doc'
import { roomOf, Visits } from '../src/live/session'
import { readLevel } from '../src/model/read'
import { isGrouped, newScore, Note, Obj, Score } from '../src/model/types'
import { writeLevel } from '../src/model/write'
import { randomChart } from './randomChart'

/** Everything about a chart except the order things are kept in. */
const plain = (s: Score) => [
    [s.life, s.musicOffset, s.layers.map((l) => [l.key, l.name, l.speed])],
    ...[...s.objs.values()].sort((a, b) => a.id - b.id).map((o) => Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1))),
    ...[...s.holds].sort((a, b) => a[0] - b[0]),
].map((x) => JSON.stringify(x))
const alike = (a: Score, b: Score) => {
    const [x, y] = [plain(a), plain(b)]
    const [inA, inB] = [new Set(x), new Set(y)]
    const [onlyA, onlyB] = [x.filter((l) => !inB.has(l)), y.filter((l) => !inA.has(l))]
    expect([onlyA.slice(0, 4), onlyB.slice(0, 4)]).toEqual([[], []])
}
/** Plain throws, since `expect` is too slow for this many. */
const must = (ok: boolean, what: string) => {
    if (!ok) throw new Error(what)
}
const sound = (s: Score) => {
    const inHold = new Set<number>()
    for (const [id, h] of s.holds) {
        must(h.start === id, 'hold is named after its start')
        for (const x of [h.start, ...h.mids, h.end]) {
            const n = s.objs.get(x)
            const role = x === h.start ? 'start' : x === h.end ? 'end' : 'mid'
            must(n?.kind === 'note' && n.role === role && n.hold === id && !inHold.has(x), `piece ${x} of hold ${id} is ${JSON.stringify(n)}`)
            inHold.add(x)
        }
        const pieces = [h.start, ...h.mids, h.end].map((x) => s.objs.get(x) as Note)
        const ticks = pieces.filter((n) => n.step !== 'skip').map((n) => n.tick)
        must(pieces.every((n) => n.tick >= Math.min(...ticks) && n.tick <= Math.max(...ticks)), `skip left hold ${id}`)
    }
    const once = new Set<string>()
    for (const o of s.objs.values()) {
        if (o.kind === 'note' && !inHold.has(o.id)) must(o.role === 'tap' && !o.hold, `scrap ${JSON.stringify(o)}`)
        if (isGrouped(o)) must(!!s.layers[o.layer], 'layer exists')
        const key = o.kind === 'bpm' ? 'b' + o.tick : o.kind === 'sig' ? 's' + o.measure : ''
        if (key) must(!once.has(key), 'one tempo and signature per place')
        once.add(key)
    }
    must(once.has('b0') && once.has('s0'), 'song begins with a tempo and a signature')
    must(new Set(s.layers.map((l) => l.name)).size === s.layers.length, 'layer names differ')
}
const rng = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const room = (start: Score, people: number) => {
    const log: Entry[] = []
    const all = Array.from({ length: people }, (_, i) => {
        const editor = new Editor()
        editor.load(unpack(JSON.parse(JSON.stringify(pack(start)))), 'x.gz')
        const doc = new LiveDoc(editor.score, undefined, i, 'p' + i, () => {})
        editor.live = doc
        return { editor, doc, at: 0 }
    })
    type Person = (typeof all)[number]
    const send = (p: Person, n = Infinity) => {
        for (const e of p.doc.waiting.slice(0, n)) if (!log.some((x) => x.id === e.id)) log.push(JSON.parse(JSON.stringify(e)))
    }
    const fetch = (p: Person, n = Infinity) => {
        const next = p.doc.receive(log.slice(p.at, p.at + n))
        p.at = Math.min(log.length, p.at + n)
        if (next) p.editor.adopt(next)
    }
    const settle = () => {
        for (const p of all) send(p)
        for (const p of all) fetch(p)
    }
    return { all, log, send, fetch, settle }
}
const same = (r: ReturnType<typeof room>) => {
    r.settle()
    for (const p of r.all) {
        expect(p.doc.waiting.length).toBe(0)
        sound(p.editor.score)
        alike(p.editor.score, r.all[0].editor.score)
        alike(p.doc.view(), p.editor.score)
    }
    return r.all[0].editor.score
}

const ROUNDS = +(process.env.ROUNDS ?? 40)
const TOOLS: Tool[] = ['speed', 'skip', 'nhider', 'chider']
const MODS: Mod[] = ['flick-up', 'flick-none', 'win-great', 'skip', 'hidden', 'tick-none', 'sfx-2', 'conn-3', 'ease', 'sim', 'type', 'plain-none', 'mark', 'reset', 'delete']
const act = (e: Editor, r: () => number) => {
    const pick = <T>(a: T[]) => a[Math.floor(r() * a.length)]
    const [tick, lane] = [Math.floor(r() * 32) * 240, Math.floor(r() * 9) - 4]
    const some = () => {
        const ids = [...e.score.objs.keys()]
        const from = Math.floor(r() * ids.length)
        e.select(ids.slice(from, from + 1 + Math.floor(r() * r() * 12)))
    }
    const layer = Math.floor(r() * e.score.layers.length)
    const n = r()
    if (n < 0.14) e.placeTap(tick, lane, [])
    else if (n < 0.24) e.placeHold({ tick, lane }, { tick: tick + 240 * Math.ceil(r() * 6), lane: -lane }, [], [])
    else if (n < 0.36) e.placeTick(tick, lane, r() < 0.3 ? ['skip'] : [])
    else if (n < 0.42) e.placeModifier(pick(TOOLS), tick, 5, [])
    else if (n < 0.46) e.placeTiming(pick(['bpm', 'sig', 'wp']), tick, 5)
    else if (n < 0.6) {
        some()
        const id = [...e.sel][0]
        const base = e.score
        const next = e.moved(base, e.sel, id, (Math.floor(r() * 13) - 6) * 240, Math.floor(r() * 5) - 2)
        if (next !== base) e.commit('Move', base, next)
    } else if (n < 0.68) {
        some()
        e.remove()
    } else if (n < 0.76) {
        some()
        e.apply(e.sel, [pick(MODS)])
    } else if (n < 0.86) e.undo()
    else if (n < 0.9) e.redo()
    else if (n < 0.92) {
        some()
        if (r() < 0.6) e.group()
        else e.ungroup()
    } else if (n < 0.94) {
        some()
        const clip = e.copy()
        if (clip) {
            e.startPaste(false, clip)
            e.confirmPaste(tick, 0)
        }
    } else if (n < 0.955 && e.score.layers.length < 6) e.addLayer('layer')
    else if (n < 0.965) e.moveLayer(layer, r() < 0.5 ? 1 : -1)
    else if (n < 0.975) e.dropLayer(layer, r() < 0.5)
    else if (n < 0.985) {
        some()
        e.moveToLayer(layer)
    } else if (n < 0.99) e.patchLayer(layer, { name: pick(['a', 'b', 'c']) })
    else if (n < 0.995) e.patchLayer(layer, { hidden: r() < 0.5 })
    else e.edit('x', (d) => (d.life = 1 + Math.floor(r() * 50)))
    e.setLayer(Math.floor(r() * e.score.layers.length))
    e.showAll = r() < 0.7
}

describe('editing together', () => {
    it('ends with the same sound chart for everyone, whatever they do', () => {
        for (let seed = 0; seed < ROUNDS; seed++) {
            const r = rng(seed)
            const game = room(seed % 2 ? randomChart(seed) : newScore(), 2 + (seed % 2))
            for (let i = 0; i < 160; i++) {
                const p = game.all[Math.floor(r() * game.all.length)]
                const n = r()
                try {
                    if (n < 0.6) act(p.editor, r)
                    else if (n < 0.8) game.send(p, 1 + Math.floor(r() * 3))
                    else game.fetch(p, 1 + Math.floor(r() * 4))
                    sound(p.editor.score)
                } catch (e) {
                    throw new Error(`seed ${seed} step ${i} (${n.toFixed(2)})`, { cause: e })
                }
            }
            const s = same(game)
            const again = readLevel(JSON.parse(JSON.stringify(writeLevel(s, 30))))
            expect(again.objs.size).toBe(s.objs.size)
        }
    })
    it('sends what an edit did and nothing else', () => {
        for (let seed = 0; seed < ROUNDS / 2; seed++) {
            const r = rng(seed + 1000)
            const e = new Editor()
            e.load(randomChart(seed), '')
            for (let i = 0; i < 60; i++) {
                const before = e.score
                act(e, r)
                const c = diff(before, e.score)
                if (c) alike(applyChange(before, JSON.parse(JSON.stringify(c))), e.score)
                else alike(before, e.score)
            }
        }
    })

    const taps = (e: Editor) => [...e.score.objs.values()].filter((o): o is Note => o.kind === 'note').sort((a, b) => a.tick - b.tick)
    const two = (prepare: (e: Editor) => void) => {
        const e = new Editor()
        prepare(e)
        const game = room(e.score, 2)
        return { game, a: game.all[0].editor, b: game.all[1].editor }
    }
    it('keeps both edits of one note', () => {
        const { game, a, b } = two((e) => e.placeTap(480, 0, []))
        const id = taps(a)[0].id
        a.apply([id], ['flick-up'])
        b.commit('Move', b.score, b.moved(b.score, new Set([id]), id, 480, 2))
        same(game)
        expect(taps(a)[0]).toMatchObject({ flick: 'up', tick: 960, lane: 2 })
    })
    it('undoes only what one did oneself', () => {
        const { game, a, b } = two((e) => e.placeTap(480, 0, []))
        a.placeTap(960, 1, [])
        b.placeTap(1440, 2, [])
        same(game)
        a.undo()
        same(game)
        expect(taps(b).map((n) => n.tick)).toEqual([480, 1440])
        a.redo()
        b.undo()
        same(game)
        expect(taps(a).map((n) => n.tick)).toEqual([480, 960])
    })
    it('does not undo over what the other did to the same value', () => {
        const { game, a, b } = two((e) => e.placeTap(480, 0, []))
        const id = taps(a)[0].id
        a.apply([id], ['flick-up'])
        same(game)
        b.apply([id], ['flick-left'])
        same(game)
        a.undo()
        expect(taps(a)[0].flick).toBe('left')
    })
    it('puts ticks of both into one hold', () => {
        const { game, a, b } = two((e) => e.placeHold({ tick: 0, lane: 0 }, { tick: 1920, lane: 0 }, [], []))
        a.placeTick(960, 0, [])
        b.placeTick(480, 1, [])
        const s = same(game)
        const [h] = s.holds.values()
        expect(h.mids.map((m) => s.objs.get(m)!.tick)).toEqual([480, 960])
    })
    it('leaves no scraps of a hold that the other deleted', () => {
        const { game, a, b } = two((e) => e.placeHold({ tick: 0, lane: 0 }, { tick: 1920, lane: 0 }, [], []))
        a.selectAll()
        a.remove()
        b.placeTick(480, 1, [])
        expect(taps(a).length + [...same(game).holds].length).toBe(0)
    })
    it('keeps things on their layer when layers move and go', () => {
        const { game, a, b } = two((e) => {
            e.addLayer('one')
            e.addLayer('two')
        })
        b.setLayer(2)
        b.placeTap(480, 0, [])
        a.dropLayer(1, false)
        const s = same(game)
        expect(s.layers[(taps(b)[0] as Obj & { layer: number }).layer].name).toBe('two')
        expect(s.layers[b.layer].name).toBe('two')
    })
    it('passes on chat messages without touching the chart', () => {
        const r = room(newScore(), 2)
        const [a, b] = r.all
        a.editor.placeTap(480, 1)
        a.doc.say({ name: 'Anna', slot: 0, text: 'hi', at: 1 })
        expect(a.doc.lines).toMatchObject([{ text: 'hi', mine: true, waiting: true }])
        r.settle()
        const before = b.editor.score
        b.doc.say({ name: 'Ben', slot: 1, text: 'hello', at: 2 })
        r.settle()
        for (const p of r.all) expect(p.doc.lines.map((l) => [l.name, l.text, !!l.mine, !!l.waiting])).toEqual([['Anna', 'hi', p === a, false], ['Ben', 'hello', p === b, false]])
        expect(b.editor.score).toBe(before)
        a.editor.undo()
        r.settle()
        expect(b.doc.lines).toHaveLength(2)
        expect(b.editor.score.objs.size).toBe(2)
        // What was read before a reload stays, and is not there twice
        const old = [{ id: 'old', name: 'Anna', slot: 0, text: 'long ago', at: 0 }, a.doc.lines[0]]
        a.doc.remember(old)
        expect(a.doc.lines.map((l) => l.text)).toEqual(['long ago', 'hi', 'hello'])
        b.doc.receive([{ id: 'x:1', change: { chat: { text: 5, slot: 99 } as never } }])
        expect(b.doc.lines[2]).toMatchObject({ text: '5', slot: 0, name: '' })
    })
    it('takes an edit only once, however often it arrives', () => {
        const { game, a, b } = two(() => {})
        a.placeTap(480, 0, [])
        game.settle()
        const again = game.log[0]
        game.log.push(again)
        b.selectAll()
        same(game)
        expect(taps(b).length).toBe(1)
    })
})

it('finds the room in an invite link', () => {
    const room = 'Ab_-'.repeat(5) + 'xy'
    for (const s of [`https://a.example/?live=${room}`, ` http://localhost:5199/x/?level=1&live=${room}#a\n`, room]) expect(roomOf(s)).toBe(room)
    for (const s of ['', 'hello', `https://a.example/?live=${room}z`, `https://a.example/${room}`, '?live=short']) expect(roomOf(s)).toBe(undefined)
})

describe('the chart from before someone came', () => {
    const tap = (e: Editor, tick: number) => void e.edit('Tap', (d) => void d.add({ ...note, tick }))
    const note = { kind: 'note', role: 'tap', lane: 0, layer: 0, sub: 0, hold: 0, flick: 'none', step: 'normal', sfx: 0, connSfx: 0, shorten: 0, invertSim: false, marker: 0, comment: '' } as const
    const taps = (s: Score) => [...s.objs.values()].filter((o) => o.kind === 'note').map((o) => o.tick).sort((a, b) => a - b)

    it('is kept and can be gone back to, for everyone', () => {
        const { all, settle } = room(newScore(), 3)
        const [host, good, bad] = all
        tap(host.editor, 0)
        tap(good.editor, 480)
        settle()
        bad.doc.say({ name: 'x', slot: 2, text: 'hi', at: 1 })
        settle()
        tap(good.editor, 960)
        settle()
        bad.editor.selectAll()
        bad.editor.remove()
        tap(bad.editor, 1440)
        settle()
        tap(good.editor, 1920)
        settle()
        expect(taps(host.editor.score)).toEqual([1440, 1920])
        host.editor.restore('Roll back', host.doc.before.get('p2')!.score)
        settle()
        for (const p of all) expect(taps(p.editor.score)).toEqual([0, 480, 960])
        alike(host.editor.score, good.editor.score)
        host.editor.undo()
        settle()
        for (const p of all) expect(taps(p.editor.score)).toEqual([1440, 1920])
    })
    it('is another one once the host opens another chart', () => {
        for (let seed = 1; seed <= 20; seed++) {
            const { all, settle, send, fetch } = room(readLevel(writeLevel(randomChart(seed))), 3)
            const [host, a, b] = all
            tap(a.editor, 480)
            settle()
            const next = readLevel(writeLevel(randomChart(seed + 100)))
            // Edits that are still on their way must not end up in the new chart
            a.editor.selectAll()
            a.editor.remove()
            send(b)
            host.editor.score = host.doc.replace(next, 'Next', { id: 's', name: 's' })
            send(host)
            send(a)
            b.editor.selectAll()
            b.editor.flip()
            for (const p of all) fetch(p)
            expect([a, b].map((p) => p.doc.takeNewChart())).toEqual([{ name: 'Next' }, { name: 'Next' }])
            expect(host.doc.takeNewChart()).toBe(undefined)
            expect(b.doc.waiting).toEqual([])
            settle()
            for (const p of all) {
                alike(p.doc.view(), host.doc.view())
                sound(p.doc.view())
                expect(p.doc.song?.id).toBe('s')
            }
            // The same chart as the one that was opened, whatever the ids
            expect(writeLevel(host.doc.view()).entities.length).toBe(writeLevel(next).entities.length)
            const shape = (s: Score) => [...s.objs.values()].map((o) => JSON.stringify({ ...o, id: 0, hold: 0, layer: isGrouped(o) ? s.layers[o.layer].name : '' })).sort()
            expect(shape(host.doc.view())).toEqual(shape(next))
            tap(b.editor, 960)
            settle()
            expect(shape(host.doc.before.get('p2')!.score)).toEqual(shape(next))
        }
    })
    it('is unknown for those who had begun earlier', () => {
        const doc = new LiveDoc(newScore(), undefined, 0, 'me', () => {})
        doc.receive([{ id: 'a:7', change: { life: 3 } }, { id: 'b:1', change: { life: 4 } }, { id: 'me:1', change: { life: 5 } }])
        expect([...doc.before].map(([me, b]) => [me, b?.score.life])).toEqual([['a', undefined], ['b', 3]])
    })
    it('goes back to the first time the page was opened, unless that was another day', () => {
        const at = (life: number, when: number) => ({ score: { ...newScore(), life }, at: when })
        const before = new Map([['m1', at(1, 10)], ['m2', at(2, 20)]])
        const v = new Visits(() => before)
        v.see('ben', 'm1', 0)
        expect(v.of('ann')).toBe('none')
        v.see('ben', 'm2', 60_000)
        expect(v.of('ben')).toMatchObject({ score: { life: 1 } })
        const later = new Visits(() => before)
        later.load(structuredClone(v.save()), 100_000)
        expect(later.of('ben')).toMatchObject({ score: { life: 1 } })
        v.see('ben', 'm2', 60_000 + 3_600_000)
        expect(v.of('ben')).toMatchObject({ score: { life: 2 } })
        v.early([{ id: 'cleo', me: 'm3' }, { id: 'ben', me: 'm2' }])
        v.see('cleo', 'm3')
        expect(v.of('cleo')).toBe(undefined)
        expect(v.of('ben')).toMatchObject({ score: { life: 2 } })
    })
})
