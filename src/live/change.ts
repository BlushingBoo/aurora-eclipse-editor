/**
 * What one edit changed, small enough to send and safe to apply to a chart that
 * someone else has changed in the meantime.
 *
 * Everybody applies the same changes in the same order to the same chart, so
 * `applyChange` must give the same result everywhere: nothing in here may depend
 * on settings, on time or on chance. Its rules:
 * - Each value of an object counts on its own: one can move a note while the other makes it a flick.
 * - For the same value the later change wins.
 * - A deleted object stays deleted.
 * - Holds, tempos, time signatures and layers are mended if two edits do not fit together.
 */
import { arrangeHold, keepSkipsInside } from '../editor/draft'
import { Timing } from '../model/tempo'
import { byTickLane, GroupedObj, Hold, isGrouped, Layer, Note, Obj, OTHER_ID_BASE, Score } from '../model/types'

type Fields = Record<string, unknown>
/** An object whose `layer` is the key of the layer, since numbers shift when layers come and go. */
type Loose = Fields & { id: number }

/** Which song belongs to the chart. The id tells its contents apart. The file itself goes from person to person. */
export interface Song {
    id: string
    name: string
}

/** A chat message. It travels among the edits, so it arrives once, in the same order for everyone, and needs no questions of its own. */
export interface Said {
    name: string
    slot: number
    text: string
    /** When it was sent, by the sender's clock. */
    at: number
}

export interface Change {
    chat?: Said
    add?: Loose[]
    set?: [id: number, fields: Fields][]
    del?: number[]
    holds?: [id: number, hold: Hold | null][]
    life?: number
    offset?: number
    song?: Song
    /** Another chart was opened for everyone. The rest of the change turns the old one into it; no song here means that it has none. */
    chart?: { name: string }
    layers?: {
        add?: { key: string; name: string; speed: string }[]
        set?: [key: string, fields: { name?: string; speed?: string }][]
        del?: string[]
        order?: string[]
    }
}

const loosen = (s: Score, o: Obj): Loose => (isGrouped(o) ? { ...o, layer: s.layers[o.layer]?.key ?? '' } : { ...o })
const sameHold = (a?: Hold, b?: Hold) => a === b || (!!a && !!b && a.start === b.start && a.end === b.end && a.mids.join() === b.mids.join())

/**
 * The change that leads from one chart to another. With `now`, a later state of `from`, it
 * leaves alone whatever is no longer as it was in `from`.
 */
export const diff = (from: Score, to: Score, now = from): Change | undefined => {
    const c: Change = {}
    const layersMoved = from.layers !== to.layers && from.layers.map((l) => l.key).join() !== to.layers.map((l) => l.key).join()
    const add: Loose[] = []
    const set: [number, Fields][] = []
    for (const [id, o] of to.objs) {
        const old = from.objs.get(id)
        if (!old) {
            if (!now.objs.has(id)) add.push(loosen(to, o))
            continue
        }
        if (old === o && !layersMoved) continue
        const cur = now.objs.get(id)
        if (!cur) continue
        const [a, b, n] = [loosen(from, old), loosen(to, o), cur === old && now === from ? undefined : loosen(now, cur)]
        const fields: Fields = {}
        let any = false
        for (const k in b)
            if (a[k] !== b[k] && (!n || n[k] === a[k])) {
                fields[k] = b[k]
                any = true
            }
        if (any) set.push([id, fields])
    }
    const del = [...from.objs.keys()].filter((id) => !to.objs.has(id) && now.objs.has(id))
    const holds: [number, Hold | null][] = []
    if (from.holds !== to.holds) {
        for (const [id, h] of to.holds) if (!sameHold(from.holds.get(id), h)) holds.push([id, h])
        for (const id of from.holds.keys()) if (!to.holds.has(id)) holds.push([id, null])
    }
    if (add.length) c.add = add
    if (set.length) c.set = set
    if (del.length) c.del = del
    if (holds.length) c.holds = holds
    if (from.life !== to.life && now.life === from.life) c.life = to.life
    if (from.musicOffset !== to.musicOffset && now.musicOffset === from.musicOffset) c.offset = to.musicOffset
    if (from.layers !== to.layers) {
        const layers = diffLayers(from.layers, to.layers, now.layers)
        if (Object.keys(layers).length) c.layers = layers
    }
    return Object.keys(c).length ? c : undefined
}
const diffLayers = (from: Layer[], to: Layer[], now: Layer[]) => {
    const out: NonNullable<Change['layers']> = {}
    const by = (list: Layer[], key: string) => list.find((l) => l.key === key)
    const add = to.filter((l) => !by(from, l.key) && !by(now, l.key)).map(({ key, name, speed }) => ({ key, name, speed }))
    const del = from.filter((l) => !by(to, l.key) && by(now, l.key)).map((l) => l.key)
    const set: [string, { name?: string; speed?: string }][] = []
    for (const l of to) {
        const [a, n] = [by(from, l.key), by(now, l.key)]
        if (!a || !n) continue
        const f: { name?: string; speed?: string } = {}
        if (a.name !== l.name && a.name === n.name) f.name = l.name
        if (a.speed !== l.speed && a.speed === n.speed) f.speed = l.speed
        if (Object.keys(f).length) set.push([l.key, f])
    }
    // Where a new layer goes, or that some have traded places
    const kept = from.filter((l) => by(to, l.key)).map((l) => l.key)
    const expected = [...kept, ...to.filter((l) => !by(from, l.key)).map((l) => l.key)].join()
    const order = to.map((l) => l.key)
    if (add.length) out.add = add
    if (del.length) out.del = del
    if (set.length) out.set = set
    if (order.join() !== expected) out.order = order
    return out
}

/** Goes from `from` back to `to` in a chart that others have changed since: whatever they touched stays as it is. */
export const takeBack = (now: Score, from: Score, to: Score) => {
    if (now === from) return to
    const c = diff(from, to, now)
    return c ? applyChange(now, c) : now
}

export const applyChange = (s: Score, c: Change): Score => {
    const objs = new Map(s.objs)
    const holds = new Map(s.holds)
    const layers = c.layers ? changeLayers(s.layers, c.layers) : s.layers
    if (c.layers) followLayers(objs, s.layers, layers)
    const layerAt = (key: unknown) => Math.max(0, layers.findIndex((l) => l.key === key))
    const tighten = (f: Fields) => ('layer' in f ? { ...f, layer: layerAt(f.layer) } : f)

    const touched = new Set<number>()
    const loose = new Set<number>()
    const subs = new Set<number>()
    const note = (o?: Obj) => {
        if (o?.kind === 'note' && o.hold) loose.add(o.hold)
        if (o && isGrouped(o) && o.sub) subs.add(o.sub)
    }
    for (const id of c.del ?? []) {
        note(objs.get(id))
        objs.delete(id)
    }
    for (const o of c.add ?? []) {
        if (objs.has(o.id)) continue
        const made = tighten(o) as unknown as Obj
        objs.set(o.id, made)
        touched.add(o.id)
        note(made)
    }
    for (const [id, f] of c.set ?? []) {
        const old = objs.get(id)
        if (!old) continue
        const next = { ...old, ...tighten(f) } as Obj
        objs.set(id, next)
        touched.add(id)
        note(old)
        note(next)
    }
    for (const [id, h] of c.holds ?? []) {
        loose.add(id)
        if (h) holds.set(id, h)
        else holds.delete(id)
    }
    if (loose.size) mendHolds(s, objs, holds, loose)
    if (subs.size) mendGroups(objs, subs)
    mendTiming(s, objs, touched, !!c.del)
    return { life: c.life ?? s.life, musicOffset: c.offset ?? s.musicOffset, layers, objs, holds }
}

const changeLayers = (old: Layer[], c: NonNullable<Change['layers']>): Layer[] => {
    let out = [...old]
    const free = (name: string, key: string) => {
        let n = name
        for (let i = 1; out.some((l) => l.key !== key && l.name === n); i++) n = `${name} (${i})`
        return n
    }
    for (const l of c.add ?? []) if (!out.some((x) => x.key === l.key)) out.push({ ...l, name: free(l.name, l.key), hidden: false })
    for (const [key, f] of c.set ?? []) out = out.map((l) => (l.key === key ? { ...l, ...f, name: free(f.name ?? l.name, key) } : l))
    if (c.order) {
        // Those that the author did not know of stay where they are
        const known = c.order.flatMap((k) => out.find((l) => l.key === k) ?? [])
        let i = 0
        out = out.map((l) => (known.includes(l) ? known[i++] : l))
    }
    const left = out.filter((l) => !c.del?.includes(l.key))
    // Two people can delete different layers at the same time, but one has to stay
    return left.length ? left : [out[0]]
}
/** Objects keep their layer. What was left on a deleted one goes to the layer before it. */
const followLayers = (objs: Map<number, Obj>, old: Layer[], now: Layer[]) => {
    const to = old.map((_, i) => {
        for (let j = i; j >= 0; j--) {
            const at = now.findIndex((l) => l.key === old[j].key)
            if (at >= 0) return at
        }
        return 0
    })
    if (to.every((t, i) => t === i)) return
    for (const [id, o] of objs) if (isGrouped(o) && to[o.layer] !== o.layer) objs.set(id, { ...o, layer: to[o.layer] ?? 0 } as Obj)
}

const inOrder = (objs: Map<number, Obj>, h: Hold) => {
    const [a, b] = [objs.get(h.start), objs.get(h.end)]
    return !!a && !!b && byTickLane(a, b) <= 0 && h.mids.every((id) => {
        const m = objs.get(id) as Note | undefined
        return !m || m.step === 'skip' || (byTickLane(a, m) <= 0 && byTickLane(m, b) <= 0)
    })
}
/** The notes say which hold they belong to; the list of holds only follows them. */
const mendHolds = (before: Score, objs: Map<number, Obj>, holds: Map<number, Hold>, loose: Set<number>) => {
    // The hold got another start meanwhile, and with it another number
    const homeOf = (id: number) => {
        for (let i = 0; i < 8 && !holds.has(id); i++) {
            const o = objs.get(id)
            if (o?.kind !== 'note' || !o.hold || o.hold === id) break
            id = o.hold
        }
        return id
    }
    const pieces = new Map<number, Note[]>([...loose].map((id) => [id, []]))
    const strays: Note[] = []
    for (const o of objs.values()) {
        if (o.kind !== 'note' || !loose.has(o.hold)) continue
        const home = homeOf(o.hold)
        if (home !== o.hold) strays.push({ ...o, hold: home })
        else pieces.get(home)!.push(o)
    }
    for (const n of strays) {
        objs.set(n.id, n)
        if (!pieces.has(n.hold)) pieces.set(n.hold, [...objs.values()].filter((o): o is Note => o.kind === 'note' && o.hold === n.hold))
        else if (!pieces.get(n.hold)!.some((o) => o.id === n.id)) pieces.get(n.hold)!.push(n)
    }
    // All of them go first: a hold can get the number that another one had until now
    const listedAs = new Map([...pieces.keys()].map((id) => [id, holds.get(id)]))
    for (const id of pieces.keys()) holds.delete(id)
    for (const [id, found] of pieces) {
        const all = keepSkipsInside(objs, found).sort((a, b) => byTickLane(a, b) || a.id - b.id)
        if (all.length < 2) {
            // A piece alone is what is left of a hold that someone else deleted
            for (const n of all) objs.delete(n.id)
            continue
        }
        const h = listedAs.get(id)
        const listed = h && [h.start, ...h.mids, h.end]
        const complete = !!listed && h.start === id && listed.length === all.length && all.every((n) => listed.includes(n.id))
        const old = before.holds.get(id)
        // Some charts have holds that run backwards on purpose. Those are never the result of an edit
        if (complete && (inOrder(objs, h) || !old || !inOrder(before.objs, old))) {
            holds.set(id, h)
            for (const n of all) {
                const role = n.id === h.start ? 'start' : n.id === h.end ? 'end' : 'mid'
                if (n.role !== role) objs.set(n.id, { ...n, role, step: role !== 'mid' && n.step === 'skip' ? 'normal' : n.step, connSfx: role === 'start' ? 0 : n.connSfx })
            }
        } else arrangeHold(objs, holds, id, all)
    }
}
/** A group lies on one layer. */
const mendGroups = (objs: Map<number, Obj>, subs: Set<number>) => {
    const first = new Map<number, GroupedObj>()
    const members: GroupedObj[] = []
    for (const o of objs.values()) {
        if (!isGrouped(o) || !subs.has(o.sub)) continue
        members.push(o)
        const f = first.get(o.sub)
        if (!f || o.id < f.id) first.set(o.sub, o)
    }
    for (const o of members) {
        const { layer } = first.get(o.sub)!
        if (o.layer !== layer) objs.set(o.id, { ...o, layer } as Obj)
    }
}
/** One tempo per tick, one time signature per measure, and the song begins with both. */
const mendTiming = (before: Score, objs: Map<number, Obj>, touched: Set<number>, deleted: boolean) => {
    const isTime = (o?: Obj) => o?.kind === 'bpm' || o?.kind === 'sig'
    if (!deleted && ![...touched].some((id) => isTime(objs.get(id)))) return
    const at = new Map<string, Obj>()
    for (const o of [...objs.values()]) {
        if (o.kind !== 'bpm' && o.kind !== 'sig') continue
        const key = o.kind + (o.kind === 'bpm' ? o.tick : o.measure)
        const other = at.get(key)
        const wins = !other || (touched.has(o.id) !== touched.has(other.id) ? touched.has(o.id) : o.id > other.id)
        if (other) objs.delete(wins ? other.id : o.id)
        if (wins) at.set(key, o)
    }
    for (const kind of ['bpm', 'sig'] as const) {
        if (at.has(kind + 0)) continue
        for (const o of before.objs.values()) if (o.kind === kind && (o.kind === 'bpm' ? o.tick : o.measure) === 0) objs.set(o.id, o)
    }
    const timing = new Timing({ objs } as Score)
    for (const o of objs.values()) {
        if (o.kind !== 'sig') continue
        const tick = timing.measureToTick(o.measure)
        if (tick !== o.tick) objs.set(o.id, { ...o, tick })
    }
}

/** Ids this far beyond the last one are left to edits that others are just making. */
const ROOM_FOR_OTHERS = 4096
/**
 * Turns a chart into quite another one. No object keeps its id, so an edit that was meant for the
 * old chart and comes late finds nothing to change.
 */
export const replaceAll = (now: Score, then: Score): Change => {
    const first = (notes: boolean) => [...now.objs.keys()].reduce((m, id) => (id < OTHER_ID_BASE === notes ? Math.max(m, id) : m), notes ? 0 : OTHER_ID_BASE) + ROOM_FOR_OTHERS
    let [note, other] = [first(true), first(false)]
    const ids = new Map([...then.objs.keys()].sort((a, b) => a - b).map((id) => [id, id < OTHER_ID_BASE ? note++ : other++]))
    const to = (id: number) => ids.get(id)!
    // Layers of the same name go on, as two of that name cannot be there for a moment
    const keys = new Set(now.layers.map((l) => l.key))
    let n = 0
    const fresh = () => {
        while (keys.has('n' + n)) n++
        keys.add('n' + n)
        return 'n' + n
    }
    const layers = then.layers.map((l) => ({ ...l, key: now.layers.find((x) => x.name === l.name)?.key ?? fresh() }))
    const objs = new Map([...then.objs.values()].map((o) => [to(o.id), { ...o, id: to(o.id), ...(o.kind === 'note' && o.hold ? { hold: to(o.hold) } : {}) } as Obj]))
    const holds = new Map([...then.holds].map(([id, h]) => [to(id), { start: to(h.start), mids: h.mids.map(to), end: to(h.end) }]))
    return diff(now, { ...then, layers, objs, holds }) ?? {}
}

/** A whole chart as plain data, for those who join. */
export interface Packed {
    life: number
    offset: number
    layers: { key: string; name: string; speed: string }[]
    objs: Obj[]
    holds: [number, Hold][]
    song?: Song
}
export const pack = (s: Score, song?: Song): Packed => ({
    song, life: s.life, offset: s.musicOffset, layers: s.layers.map(({ key, name, speed }) => ({ key, name, speed })), objs: [...s.objs.values()], holds: [...s.holds],
})
export const unpack = (p: Packed): Score => ({
    life: p.life, musicOffset: p.offset, layers: p.layers.map((l) => ({ ...l, hidden: false })), objs: new Map(p.objs.map((o) => [o.id, o])), holds: new Map(p.holds),
})
