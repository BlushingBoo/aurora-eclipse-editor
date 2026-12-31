import { Timing } from '../model/tempo'
import { byTickLane, GroupedObj, Hold, holdInTime, isGrouped, Layer, NewObj, Note, Obj, OTHER_ID_BASE, Score } from '../model/types'

/** Hands out ids. People who edit together each use their own share of the numbers, so that theirs never clash. */
export interface Ids {
    slot: number
    note: number
    other: number
}
export const SLOTS = 8

/** As in MMW4A, skips stay between the first and the last piece of the outline. Gives the pieces back. */
export const keepSkipsInside = (objs: Map<number, Obj>, all: Note[]) => {
    const ticks = all.filter((n) => n.step !== 'skip').map((n) => n.tick)
    const [min, max] = [Math.min(...ticks), Math.max(...ticks)]
    if (ticks.length < 2) return all
    return all.map((n) => {
        const tick = Math.min(max, Math.max(min, n.tick))
        if (tick === n.tick) return n
        const next = { ...n, tick }
        objs.set(n.id, next)
        return next
    })
}

/** Links the pieces of a hold in order of time: the first and the last of the outline are its start and end. */
export const arrangeHold = (objs: Map<number, Obj>, holds: Map<number, Hold>, id: number, all: Note[]) => {
    let solid = all.filter((n) => n.step !== 'skip')
    if (solid.length < 2) solid = [all[0], all[all.length - 1]]
    const start = solid[0]
    const end = solid[solid.length - 1]
    const mids = all.filter((n) => n !== start && n !== end)
    const h = holds.get(id)
    if (h && start.id === h.start && end.id === h.end && mids.length === h.mids.length && mids.every((m, i) => m.id === h.mids[i])) return
    holds.delete(id)
    holds.set(start.id, { start: start.id, mids: mids.map((m) => m.id), end: end.id })
    for (const n of all) {
        const role = n === start ? 'start' : n === end ? 'end' : 'mid'
        const step = role !== 'mid' && n.step === 'skip' ? 'normal' : n.step
        objs.set(n.id, { ...n, role, step, hold: start.id, connSfx: role === 'start' ? 0 : n.connSfx })
    }
}

/** A mutable copy of a score. Objects inside stay immutable: replace, never edit. */
export class Draft implements Score {
    life: number
    musicOffset: number
    layers: Layer[]
    objs: Map<number, Obj>
    holds: Map<number, Hold>
    private nextNote = 1
    private nextOther = OTHER_ID_BASE
    private touchedHolds = new Set<number>()

    constructor(readonly base: Score, private ids?: Ids) {
        this.life = base.life
        this.musicOffset = base.musicOffset
        this.layers = base.layers
        this.objs = new Map(base.objs)
        this.holds = new Map(base.holds)
        for (const id of base.objs.keys())
            if (id >= OTHER_ID_BASE) this.nextOther = Math.max(this.nextOther, id + 1)
            else this.nextNote = Math.max(this.nextNote, id + 1)
        if (ids) {
            ids.note = Math.max(ids.note, this.nextNote)
            ids.other = Math.max(ids.other, this.nextOther)
        }
    }

    note(id: number) {
        const o = this.objs.get(id)
        return o?.kind === 'note' ? o : undefined
    }

    patch<T extends Obj>(o: T, change: Partial<T>): T {
        const next = { ...o, ...change } as T
        const obj: Obj = next
        this.objs.set(o.id, obj)
        if (obj.kind === 'note' && obj.hold) this.touchedHolds.add(obj.hold)
        return next
    }

    add(o: NewObj): Obj {
        const id = this.newId(o.kind === 'note' ? 'note' : 'other')
        const full = { ...o, id } as unknown as Obj
        this.objs.set(id, full)
        return full
    }

    private newId(what: 'note' | 'other') {
        const { ids } = this
        if (!ids) return what === 'note' ? this.nextNote++ : this.nextOther++
        // Never the same number twice, not even after an undo
        const id = ids[what] + ((ids.slot - ids[what]) % SLOTS + SLOTS) % SLOTS
        ids[what] = id + 1
        return id
    }

    addHold(start: Note, mids: Note[], end: Note) {
        const hold = start.id
        this.patch(start, { role: 'start', hold })
        for (const m of mids) this.patch(m, { role: 'mid', hold })
        this.patch(end, { role: 'end', hold })
        this.holds.set(hold, { start: start.id, mids: mids.map((m) => m.id), end: end.id })
        this.touchedHolds.add(hold)
    }

    touchHold(id: number) {
        this.touchedHolds.add(id)
    }

    /** Deletes one object with MMW4A's hold rules. */
    remove(id: number) {
        const o = this.objs.get(id)
        if (!o) return
        // The song needs a first tempo and a first time signature
        if ((o.kind === 'bpm' && o.tick === 0) || (o.kind === 'sig' && o.measure === 0)) return
        this.objs.delete(id)
        if (o.kind !== 'note' || !o.hold) return
        const h = this.holds.get(o.hold)
        if (!h) return
        if (id === h.start || (id === h.end && !h.mids.length)) {
            for (const x of [h.start, ...h.mids, h.end]) this.objs.delete(x)
            this.holds.delete(o.hold)
        } else if (id === h.end) {
            const last = this.note(h.mids[h.mids.length - 1])!
            this.holds.set(o.hold, { ...h, mids: h.mids.slice(0, -1), end: last.id })
            this.patch(last, { role: 'end', step: last.step === 'skip' ? 'normal' : last.step })
        } else {
            this.holds.set(o.hold, { ...h, mids: h.mids.filter((x) => x !== id) })
        }
    }

    subMembers(sub: number) {
        const out: GroupedObj[] = []
        for (const o of this.objs.values()) if (isGrouped(o) && o.sub === sub) out.push(o)
        return out
    }

    /** Dissolves sublayers of which only a part is about to change hands. */
    ungroupPartial(ids: Iterable<number>) {
        const picked = new Set(ids)
        const subs = new Set<number>()
        for (const id of picked) {
            const o = this.objs.get(id)
            if (o && isGrouped(o) && o.sub) subs.add(o.sub)
        }
        for (const s of subs) {
            const members = this.subMembers(s)
            if (members.some((m) => !picked.has(m.id))) for (const m of members) this.patch(m, { sub: 0 })
        }
    }

    nextSub() {
        if (this.ids) {
            const used = new Set([...this.objs.values()].map((o) => (isGrouped(o) ? o.sub : 0)))
            for (let i = this.ids.slot || SLOTS; i < 256; i += SLOTS) if (!used.has(i)) return i
        }
        let max = 0
        for (const o of this.objs.values()) if (isGrouped(o)) max = Math.max(max, o.sub)
        if (max < 255) return max + 1
        // MMW4A keeps sublayer ids in 8 bits, so reuse gaps
        const used = new Set<number>()
        for (const o of this.objs.values()) if (isGrouped(o)) used.add(o.sub)
        for (let i = 1; i < 256; i++) if (!used.has(i)) return i
        return max + 1
    }

    finish(): Score {
        for (const id of this.touchedHolds) this.normalizeHold(id)
        this.normalizeTiming()
        return { life: this.life, musicOffset: this.musicOffset, layers: this.layers, objs: this.objs, holds: this.holds }
    }

    /** Whether nothing overtook anything in a hold. Then it stays as it is, even one that a charter made run backwards. */
    private sameOrder(id: number, h: Hold, now: Note[]) {
        const old = this.base.holds.get(id)
        if (!old || old.start !== h.start || old.end !== h.end || old.mids.join() !== h.mids.join()) return false
        return holdInTime(this.base, old).every((n, i) => n.id === now[i].id && (n.step === 'skip') === (now[i].step === 'skip'))
    }
    /** The first and last visible-outline pieces are the start and the end, whatever they were before. */
    private normalizeHold(id: number) {
        const h = this.holds.get(id)
        if (!h) return
        const all = keepSkipsInside(this.objs, [h.start, ...h.mids, h.end].map((x) => this.note(x)!).filter(Boolean)).sort(byTickLane)
        if (all.length < 2 || this.sameOrder(id, h, all)) return
        arrangeHold(this.objs, this.holds, id, all)
    }

    private normalizeTiming() {
        let changed = false
        for (const [id, o] of this.objs) if ((o.kind === 'sig' || o.kind === 'bpm') && this.base.objs.get(id) !== o) changed = true
        if (!changed && this.objs.size >= this.base.objs.size) return
        const timing = new Timing(this)
        for (const o of this.objs.values()) {
            if (o.kind !== 'sig') continue
            const tick = timing.measureToTick(o.measure)
            if (tick !== o.tick) this.objs.set(o.id, { ...o, tick })
        }
    }
}
