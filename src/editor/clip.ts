import { GroupedObj, isGrouped, NewObj, Note, Score } from '../model/types'
import { Draft } from './draft'

/** A copied pattern. Ticks count from the earliest object. */
export interface Clip {
    layers: string[]
    objs: GroupedObj[]
    holds: { start: number; mids: number[]; end: number }[]
}

export const makeClip = (s: Score, ids: Iterable<number>): Clip | undefined => {
    const picked = new Set<number>()
    const holds = new Set<number>()
    for (const id of ids) {
        const o = s.objs.get(id)
        if (!o || !isGrouped(o)) continue
        if (o.kind === 'note' && o.hold) holds.add(o.hold)
        else picked.add(id)
    }
    // Any piece brings its whole hold along
    for (const id of holds) {
        const h = s.holds.get(id)!
        for (const x of [h.start, ...h.mids, h.end]) picked.add(x)
    }
    if (!picked.size) return
    const objs = [...picked].map((id) => s.objs.get(id) as GroupedObj)
    const base = Math.min(...objs.map((o) => o.tick))
    const subTotal = new Map<number, number>()
    for (const o of s.objs.values()) if (isGrouped(o) && o.sub) subTotal.set(o.sub, (subTotal.get(o.sub) ?? 0) + 1)
    const whole = (sub: number) => objs.filter((o) => o.sub === sub).length === subTotal.get(sub)
    const keep = new Map([...new Set(objs.map((o) => o.sub))].map((x) => [x, x !== 0 && whole(x)]))
    return {
        layers: s.layers.map((l) => l.name),
        objs: objs.map((o) => ({ ...o, tick: o.tick - base, sub: keep.get(o.sub) ? o.sub : 0 })),
        holds: [...holds].map((id) => ({ ...s.holds.get(id)! })),
    }
}

export const clipCenter = (c: Clip) => {
    const lanes = c.objs.map((o) => o.lane)
    return (Math.min(...lanes) + Math.max(...lanes)) / 2
}
export const clipRange = (c: Clip) => {
    const lanes = c.objs.map((o) => o.lane)
    return [Math.min(...lanes), Math.max(...lanes)] as const
}

export const flipClip = (c: Clip): Clip => {
    const [lo, hi] = clipRange(c)
    return { ...c, objs: c.objs.map((o) => flipObj(o, lo + hi)) }
}

/** Mirrors around the middle of `sum / 2` and swaps left and right flicks. */
export const flipObj = <T extends GroupedObj>(o: T, sum: number): T => {
    const width = o.kind === 'note' ? 1 : o.width
    const lane = sum - o.lane - (width - 1) / 2
    if (o.kind === 'note' && (o.flick === 'left' || o.flick === 'right')) return { ...o, lane, flick: o.flick === 'left' ? 'right' : 'left' }
    return { ...o, lane }
}

/** Adds the clip to a draft and returns the new ids. */
export const pasteClip = (d: Draft, c: Clip, tick: number, laneOffset: number, currentLayer: number): number[] => {
    const several = new Set(c.objs.map((o) => o.layer)).size > 1
    const layerOf = (o: GroupedObj) => {
        const i = several ? d.layers.findIndex((l) => l.name === c.layers[o.layer]) : -1
        return i < 0 ? currentLayer : i
    }
    const subs = new Map<number, number>()
    const ids = new Map<number, number>()
    for (const o of c.objs) {
        let sub = 0
        if (o.sub) {
            if (!subs.has(o.sub)) subs.set(o.sub, d.nextSub())
            sub = subs.get(o.sub)!
        }
        const made = d.add({ ...o, tick: o.tick + tick, lane: o.lane + laneOffset, layer: layerOf(o), sub, ...(o.kind === 'note' ? { hold: 0 } : {}) } as NewObj)
        ids.set(o.id, made.id)
    }
    const get = (id: number) => d.note(ids.get(id)!) as Note
    for (const h of c.holds) d.addHold(get(h.start), h.mids.map(get), get(h.end))
    return [...ids.values()]
}
