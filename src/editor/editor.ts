import { fromOldEditor, isOldEditor } from '../model/oldEditor'
import { readLevel } from '../model/read'
import { gunzip, gzip } from '../model/entities'
import { gridStep, Timing } from '../model/tempo'
import {
    DEFAULT_LANE, holdInTime, isGrouped, isModifier, NewObj, newScore, Note, Obj, ofKind, Score,
} from '../model/types'
import { writeLevel } from '../model/write'
import { settings } from '../store/settings'
import { Clip, clipCenter, clipRange, flipClip, flipObj, makeClip, pasteClip } from './clip'
import { Draft } from './draft'
import { takeBack } from '../live/change'
import type { LiveDoc } from '../live/doc'
import { applyMod, giveSounds, Mod, PICK_MODS, SELECT_MODS } from './mods'

export type Tool = 'select' | 'tap' | 'hold' | 'tick' | 'speed' | 'skip' | 'nhider' | 'chider' | 'sig' | 'bpm' | 'wp'
export type SnapMode = 'absolute' | 'relative' | 'individual'
export type Topic = 'score' | 'select' | 'view' | 'tool' | 'mods' | 'cursor' | 'clip' | 'file'

interface Past {
    label: string
    before: Score
    after: Score
}

const HISTORY_LIMIT = 300
/** The field widens by itself up to this lane when something lies that far out. The screen of the game ends there. */
const OUTERMOST = 8

/** The chart being edited, plus everything the UI needs to know about it. */
/** What picking does to the selection. A family is a whole hold or group. */
export type PickMode = 'replace' | 'add' | 'remove' | 'toggle' | 'families' | 'toggle-families'

export class Editor {
    score: Score = newScore()
    timing = new Timing(this.score)
    sel = new Set<number>()
    layer = 0
    showAll = false
    tool: Tool = 'select'
    /** Modifiers held by a finger or a key, or kept on by the sticky setting. */
    mods = new Set<Mod>()
    /** The Selection button is held down, so taps select whatever the tool is. */
    selectHeld = false
    selectUsed = false
    cursor = 0
    pasting?: Clip
    fileName = ''
    dirty = false
    lastBpm = 160
    /** Set while others edit the same chart. */
    live?: LiveDoc

    private past: Past[] = []
    private future: Past[] = []
    private listeners = new Set<(t: Topic) => void>()

    on(fn: (t: Topic) => void) {
        this.listeners.add(fn)
        return () => this.listeners.delete(fn)
    }
    emit(...topics: Topic[]) {
        for (const t of topics) for (const l of this.listeners) l(t)
    }

    // ---- files ----------------------------------------------------------

    load(score: Score, fileName: string) {
        this.live = undefined
        this.measure(score)
        this.score = score
        this.timing = new Timing(score)
        this.sel.clear()
        this.past = []
        this.future = []
        this.layer = 0
        this.cursor = 0
        this.pasting = undefined
        this.fileName = fileName
        this.dirty = false
        this.emit('file', 'score', 'select', 'view', 'cursor', 'clip')
    }
    /** Returns true for a chart of the old web editor, which was translated. */
    async open(file: Blob, name: string) {
        let level
        try {
            level = JSON.parse(await gunzip(file))
        } catch {
            level = undefined
        }
        if (!Array.isArray(level?.entities)) throw new Error('This file is not a chart')
        const old = isOldEditor(level)
        this.load(readLevel(old ? fromOldEditor(level) : level), name)
        return old
    }
    save() {
        return gzip(JSON.stringify(writeLevel(this.score, settings.density)))
    }
    markSaved() {
        this.dirty = false
        this.emit('file')
    }

    // ---- history --------------------------------------------------------

    /** Runs one undoable edit. Nothing is recorded when the draft stays untouched. */
    edit(label: string, fn: (d: Draft) => void) {
        const base = this.score
        const next = this.draft(base, fn)
        if (!next) return false
        this.commit(label, base, next)
        return true
    }
    draft(base: Score, fn: (d: Draft) => void): Score | undefined {
        const d = new Draft(base, this.live?.ids)
        fn(d)
        const next = d.finish()
        return sameScore(base, next) ? undefined : next
    }
    commit(label: string, base: Score, next: Score) {
        this.past.push({ label, before: base, after: next })
        if (this.past.length > HISTORY_LIMIT) this.past.shift()
        this.future = []
        this.dirty = true
        this.measure(next)
        this.show(next)
        this.live?.local(base, next)
        this.emit('file')
    }
    /** Goes back to how the chart was at some time. Layers stay hidden or not, as that is only for oneself. */
    restore(label: string, then: Score) {
        const layers = then.layers.map((l) => ({ ...l, hidden: this.score.layers.find((x) => x.key === l.key)?.hidden ?? false }))
        if (!sameScore(this.score, { ...then, layers })) this.commit(label, this.score, { ...then, layers })
    }
    /** Shows a score without recording it, e.g. in the middle of a drag. */
    show(next: Score) {
        this.score = next
        this.timing = new Timing(next)
        let lost = false
        for (const id of this.sel) if (!next.objs.has(id)) lost = this.sel.delete(id) || lost
        if (this.layer >= next.layers.length) this.layer = next.layers.length - 1
        this.emit('score')
        if (lost) this.emit('select')
    }
    /** Shows the chart as others have changed it. What is only one's own view stays. */
    adopt(next: Score) {
        const now = this.score.layers
        const layers = next.layers.map((l) => {
            const hidden = now.find((x) => x.key === l.key)?.hidden ?? false
            return hidden === l.hidden ? l : { ...l, hidden }
        })
        const layer = layers.findIndex((l) => l.key === now[this.layer]?.key)
        const moved = layer !== this.layer
        this.layer = layer < 0 ? Math.max(0, Math.min(this.layer, layers.length - 1)) : layer
        this.dirty = true
        this.measure(next)
        this.show({ ...next, layers })
        this.emit('file')
        if (moved) this.emit('view')
    }
    get undoLabel() {
        return this.past[this.past.length - 1]?.label
    }
    get redoLabel() {
        return this.future[this.future.length - 1]?.label
    }
    undo() {
        const p = this.past.pop()
        if (p) this.step(p, this.future, p.after, p.before)
    }
    redo() {
        const p = this.future.pop()
        if (p) this.step(p, this.past, p.before, p.after)
    }
    private step(p: Past, onto: Past[], from: Score, to: Score) {
        onto.push(p)
        this.dirty = true
        const now = this.score
        // With others around only one's own edit goes back, and only where nobody has changed it since
        const next = this.live ? takeBack(now, from, to) : to
        this.measure(next)
        this.show(next)
        this.live?.local(now, next)
        this.emit('file')
    }

    // ---- view state -----------------------------------------------------

    setTool(tool: Tool) {
        this.tool = tool
        this.pasting = undefined
        this.emit('tool', 'clip')
    }
    setCursor(tick: number) {
        this.cursor = Math.max(0, Math.round(tick))
        this.emit('cursor')
    }
    setLayer(i: number) {
        this.layer = (i + this.score.layers.length) % this.score.layers.length
        if (!this.showAll) for (const id of this.sel) if (!this.editable(this.score.objs.get(id)!)) this.sel.delete(id)
        this.emit('view', 'select')
    }
    toggleShowAll() {
        this.showAll = !this.showAll
        if (!this.showAll) for (const id of this.sel) if (!this.editable(this.score.objs.get(id)!)) this.sel.delete(id)
        this.emit('view', 'select')
    }
    /** Whether taps reach this object: other layers only take part when all are shown. */
    editable(o: Obj) {
        if (!isGrouped(o)) return true
        if (this.score.layers[o.layer]?.hidden && o.layer !== this.layer) return false
        return this.showAll || o.layer === this.layer
    }
    /** The outermost whole lane on each side. */
    get maxLane() {
        return Math.max(4 + settings.laneExtension, this.reach)
    }
    /** How far out the chart goes. It waits for a drag to end, or the lanes would move under the finger. */
    private reach = 0
    private measure(score: Score) {
        let far = 0
        for (const o of score.objs.values()) far = Math.max(far, Math.abs(o.lane))
        this.reach = Math.min(OUTERMOST, Math.ceil(far))
    }

    // ---- selection ------------------------------------------------------

    select(ids: Iterable<number>, mode: PickMode = 'replace') {
        this.sel = this.picked(ids, mode)
        this.emit('select')
    }
    selectAll() {
        this.select([...this.score.objs.values()].filter((o) => isGrouped(o) && this.editable(o)).map((o) => o.id))
    }
    /** The sublayer an object is in, else its hold, else just the object. */
    family(id: number): number[] {
        const o = this.score.objs.get(id)
        if (!o || !isGrouped(o)) return o ? [id] : []
        if (o.sub) return [...this.score.objs.values()].filter((x) => isGrouped(x) && x.sub === o.sub).map((x) => x.id)
        const h = o.kind === 'note' && this.score.holds.get(o.hold)
        return h ? [h.start, ...h.mids, h.end] : [id]
    }
    /** What would be selected after picking these. */
    picked(ids: Iterable<number>, mode: PickMode): Set<number> {
        if (mode === 'families') return new Set([...ids].flatMap((id) => this.family(id)))
        const out = new Set(mode === 'replace' ? ids : this.sel)
        if (mode === 'toggle-families') {
            const seen = new Set<number>()
            for (const id of ids) {
                if (seen.has(id)) continue
                const all = this.family(id)
                const whole = all.every((x) => this.sel.has(x))
                for (const x of all) {
                    seen.add(x)
                    if (whole) out.delete(x)
                    else out.add(x)
                }
            }
        } else if (mode !== 'replace')
            for (const id of new Set(ids))
                if (mode === 'remove' || (mode === 'toggle' && this.sel.has(id))) out.delete(id)
                else out.add(id)
        return out
    }
    selectFamily(id: number, toggle: boolean) {
        this.select([id], toggle ? 'toggle-families' : 'families')
    }
    get selected(): Obj[] {
        return [...this.sel].map((id) => this.score.objs.get(id)!).filter(Boolean)
    }

    // ---- modifiers ------------------------------------------------------

    setMod(mod: Mod, on: boolean) {
        if (on === this.mods.has(mod)) return
        if (on) this.mods.add(mod)
        else this.mods.delete(mod)
        this.emit('mods')
    }
    get activeTool(): Tool {
        return this.selectHeld ? 'select' : this.tool
    }
    holdSelect(on: boolean) {
        if (on === this.selectHeld) return
        this.selectHeld = on
        this.emit('tool')
    }
    clearMods() {
        this.mods.clear()
        this.emit('mods')
    }
    /** Modifiers that change objects, as opposed to how taps select. */
    get editMods() {
        return [...this.mods].filter((m) => !SELECT_MODS.has(m))
    }
    /** Whether a held modifier only picks or removes things. */
    get picking() {
        return [...this.mods].some((m) => PICK_MODS.has(m))
    }
    apply(ids: Iterable<number>, mods: Mod[]) {
        const list = [...ids]
        if (!list.length || !mods.length) return false
        return this.edit(mods.includes('delete') ? 'Delete' : 'Change', (d) => {
            if (mods.includes('delete')) d.ungroupPartial(list)
            for (const id of list) for (const m of mods) applyMod(d, id, m)
        })
    }

    // ---- placing --------------------------------------------------------

    /** An object of ours on exactly this spot, so that nothing gets stacked. */
    at(tick: number, lane: number, kinds: (o: Obj) => boolean) {
        for (const o of this.score.objs.values()) if (o.tick === tick && o.lane === lane && kinds(o) && this.editable(o)) return o
    }
    private newNote(tick: number, lane: number): Omit<Note, 'id'> {
        return {
            kind: 'note', role: 'tap', flick: 'none', step: 'normal', hold: 0, tick, lane, layer: this.layer, sub: 0,
            shorten: 0, sfx: 0, connSfx: 0, invertSim: false, marker: 0, comment: '',
        }
    }
    private placed(id: number) {
        if (settings.selectPlaced) this.select([id])
    }
    placeTap(tick: number, lane: number, mods = this.editMods) {
        if (this.at(tick, lane, (o) => o.kind === 'note')) return
        let id = 0
        this.edit('Place note', (d) => {
            id = d.add(this.newNote(tick, lane)).id
            for (const m of mods) if (m !== 'delete') applyMod(d, id, m)
            giveSounds(d, id, mods)
        })
        this.placed(id)
    }
    placeHold(a: { tick: number; lane: number }, b: { tick: number; lane: number }, startMods: Mod[], endMods = this.editMods) {
        if (b.tick < a.tick) [a, b, startMods, endMods] = [b, a, endMods, startMods]
        if (a.tick === b.tick) b = { ...b, tick: a.tick + Math.max(1, Math.round(gridStep(settings.division))) }
        let id = 0
        this.edit('Place hold', (d) => {
            const s = d.add(this.newNote(a.tick, a.lane)) as Note
            id = s.id
            const e = d.add(this.newNote(b.tick, b.lane)) as Note
            d.addHold(s, [], e)
            for (const m of startMods) if (m !== 'delete') applyMod(d, s.id, m)
            giveSounds(d, s.id, startMods)
            for (const m of endMods) if (m !== 'delete') applyMod(d, e.id, m)
            giveSounds(d, e.id, endMods)
        })
        // As in MMW4A only the start
        this.placed(id)
    }
    /** Adds a tick to the hold that passes this point, or extends the nearest one below. */
    placeTick(tick: number, lane: number, mods = this.editMods) {
        const hold = this.holdAt(tick, lane)
        if (hold === undefined) return false
        let id = 0
        this.edit('Place hold tick', (d) => {
            const h = d.holds.get(hold)!
            const end = d.note(h.end)!
            const n = d.add({ ...this.newNote(tick, lane), layer: end.layer, role: 'mid', hold }) as Note
            id = n.id
            if (tick > end.tick) {
                d.holds.set(hold, { ...h, mids: [...h.mids, end.id], end: n.id })
                d.patch(end, { role: 'mid' })
                d.patch(n, { role: 'end' })
            } else d.holds.set(hold, { ...h, mids: [...h.mids, n.id] })
            d.touchHold(hold)
            for (const m of mods) if (m !== 'delete') applyMod(d, n.id, m)
            giveSounds(d, n.id, mods)
        })
        this.placed(id)
        return true
    }
    holdAt(tick: number, lane: number) {
        let best: number | undefined
        let bestDistance = Infinity
        const note = (id: number) => this.score.objs.get(id) as Note
        for (const [id, h] of this.score.holds) {
            const solid = holdInTime(this.score, h).filter((n) => n.step !== 'skip')
            if (!this.editable(solid[0]) && !this.editable(solid[solid.length - 1])) continue
            for (let i = 0; i + 1 < solid.length; i++) {
                const [a, b] = [solid[i], solid[i + 1]]
                if (tick <= a.tick || tick >= b.tick) continue
                const distance = Math.abs(a.lane + ((b.lane - a.lane) * (tick - a.tick)) / (b.tick - a.tick) - lane)
                if (distance < bestDistance) [best, bestDistance] = [id, distance]
            }
        }
        if (best !== undefined) return best
        for (const [id, h] of this.score.holds) {
            const end = note(h.end)
            const beats = (tick - end.tick) / 480
            if (beats <= 0 || beats > 4 || !this.editable(end)) continue
            const distance = Math.abs(lane - end.lane) + beats
            if (distance < bestDistance) [best, bestDistance] = [id, distance]
        }
        return best
    }
    placeModifier(tool: Tool, tick: number, lane: number, mods = this.editMods) {
        const kind = tool === 'nhider' || tool === 'chider' ? 'hider' : tool
        const same = (o: Obj) => o.kind === kind && isModifier(o) && o.layer === this.layer && (o.kind !== 'hider' || o.connector === (tool === 'chider'))
        if (this.at(tick, lane, same)) return
        const base = { tick, lane, layer: this.layer, sub: 0, marker: 0, comment: '', width: 1 }
        const o = (
            kind === 'speed' ? { kind, ...base, speed: 1, ease: false, add: false }
            : kind === 'skip' ? { kind, ...base, skip: 1, product: false, late: false }
            : { kind: 'hider', ...base, connector: tool === 'chider', opacity: 100, ease: false, mult: false }
        ) as NewObj
        let id = 0
        this.edit('Place modifier', (d) => {
            id = d.add(o).id
            for (const m of mods) if (m !== 'delete') applyMod(d, id, m)
        })
        this.select([id])
    }
    /** Returns the id to open an editor for, whether it is new or was already there. */
    placeTiming(tool: 'bpm' | 'sig' | 'wp', tick: number, lane: number): number {
        const measure = this.timing.measureAt(tick)
        const existing = ofKind(this.score, tool).find((o) => (o.kind === 'sig' ? o.measure === measure : o.tick === tick))
        if (existing) return existing.id
        let id = 0
        const sig = this.timing.sigAt(tick)
        this.edit('Place timing', (d) => {
            id = d.add(
                (tool === 'bpm' ? { kind: tool, tick, lane, bpm: this.timing.bpmAt(tick).bpm }
                : tool === 'wp' ? { kind: tool, tick, lane, name: 'Waypoint' }
                : { kind: tool, tick, lane, measure, num: sig.num, den: sig.den }) as NewObj,
            ).id
        })
        this.select([id])
        return id
    }

    // ---- moving ---------------------------------------------------------

    /** Moves objects from `base` by a raw distance, following the snap mode. */
    moved(base: Score, ids: ReadonlySet<number>, anchor: number, dTick: number, dLane: number): Score {
        const objs = [...ids].map((id) => base.objs.get(id)!).filter(Boolean)
        const lead = base.objs.get(anchor) ?? objs[0]
        const timing = new Timing(base)
        const step = gridStep(settings.division)
        const min = Math.min(...objs.map((o) => o.tick))
        let delta =
            settings.snapMode === 'relative' ? Math.round(dTick / step) * step
            : settings.snapMode === 'absolute' ? timing.snap(lead.tick + dTick, settings.division) - lead.tick
            : dTick
        delta = Math.max(-min, Math.round(delta))
        const lanes = objs.map((o) => o.lane)
        const unit = this.laneStep
        const lane = Math.min(this.maxLane - Math.max(...lanes), Math.max(-this.maxLane - Math.min(...lanes), Math.round(dLane / unit) * unit))
        return (
            this.draft(base, (d) => {
                for (const o of objs) {
                    if (o.kind === 'sig') {
                        const measure = o.measure === 0 ? 0 : Math.max(1, timing.measureAt(o.tick + delta + 1))
                        const taken = ofKind(base, 'sig').some((x) => x.id !== o.id && x.measure === measure)
                        d.patch(o, { lane: o.lane + lane, measure: taken ? o.measure : measure })
                    } else if (o.kind === 'bpm') {
                        const tick = o.tick === 0 ? 0 : Math.max(1, o.tick + delta)
                        const taken = ofKind(base, 'bpm').some((x) => x.id !== o.id && x.tick === tick)
                        d.patch(o, { lane: o.lane + lane, tick: taken ? o.tick : tick })
                    } else {
                        const tick = settings.snapMode === 'individual' ? timing.snap(o.tick + delta, settings.division) : o.tick + delta
                        d.patch<Obj>(o, { tick, lane: o.lane + lane })
                    }
                }
            }) ?? base
        )
    }
    get laneStep() {
        return settings.sublanes ? 0.5 : 1
    }
    snapLane(lane: number) {
        const v = Math.round(lane / this.laneStep) * this.laneStep
        return Math.min(this.maxLane, Math.max(-this.maxLane, v))
    }

    // ---- selection actions ----------------------------------------------

    private mapSelection(label: string, fn: (o: Obj, all: Obj[]) => Partial<Obj> | undefined) {
        const all = this.selected.filter(isGrouped)
        if (!all.length) return
        this.edit(label, (d) => {
            for (const o of all) {
                const change = fn(o, all)
                if (change) d.patch<Obj>(o, change)
            }
        })
    }
    remove() {
        this.apply([...this.sel], ['delete'])
    }
    /** Around the middle of the selection. */
    flip() {
        this.mapSelection('Flip', (o, all) => {
            const lanes = all.map((x) => x.lane)
            return isGrouped(o) ? flipObj(o, Math.min(...lanes) + Math.max(...lanes)) : undefined
        })
    }
    /** Around the center of the stage. */
    mirror() {
        this.mapSelection('Mirror', (o) => (isGrouped(o) ? flipObj(o, 0) : undefined))
    }
    squeeze(direction: 1 | -1) {
        this.mapSelection(direction > 0 ? 'Spread' : 'Clamp', (o, all) => {
            const lanes = all.map((x) => x.lane)
            const mid = (Math.min(...lanes) + Math.max(...lanes)) / 2
            const lane = o.lane + Math.sign(o.lane - mid) * direction * 0.5
            return { lane: Math.min(this.maxLane, Math.max(-this.maxLane, lane)) }
        })
    }
    align() {
        this.mapSelection('Align', (o, all) => {
            const lo = all.reduce((a, b) => (b.tick < a.tick ? b : a))
            const hi = all.reduce((a, b) => (b.tick > a.tick ? b : a))
            if (all.length < 3 || lo.tick === hi.tick || o.tick === lo.tick || o.tick === hi.tick) return
            return { lane: lo.lane + ((hi.lane - lo.lane) * (o.tick - lo.tick)) / (hi.tick - lo.tick) }
        })
    }
    quantize() {
        this.mapSelection('Quantize', (o) => ({ tick: this.timing.snap(o.tick, settings.division) }))
    }
    get canGroup() {
        const all = this.selected.filter(isGrouped)
        return all.some((o) => o.kind === 'note') && all.some(isModifier) && all.every((o) => !o.sub && o.layer === all[0].layer)
    }
    group() {
        if (!this.canGroup) return false
        const ids = this.selected.filter(isGrouped)
        return this.edit('Group', (d) => {
            const sub = d.nextSub()
            for (const o of ids) d.patch<Obj>(o, { sub })
        })
    }
    ungroup() {
        const subs = new Set(this.selected.filter(isGrouped).map((o) => o.sub))
        subs.delete(0)
        this.edit('Ungroup', (d) => {
            for (const s of subs) for (const o of d.subMembers(s)) d.patch<Obj>(o, { sub: 0 })
        })
    }

    // ---- clipboard ------------------------------------------------------

    clip?: Clip
    copy() {
        const c = makeClip(this.score, this.sel)
        if (!c) return
        this.clip = c
        this.emit('clip')
        return c
    }
    cut() {
        const c = this.copy()
        if (c) this.remove()
        return c
    }
    startPaste(flip = false, clip = this.clip) {
        if (!clip) return
        this.pasting = flip ? flipClip(clip) : clip
        this.emit('clip')
    }
    duplicate(flip = false) {
        if (this.copy()) this.startPaste(flip)
    }
    cancelPaste() {
        this.pasting = undefined
        this.emit('clip')
    }
    /** Lane offset that puts the middle of the clip near a lane without leaving the field. */
    pasteOffset(lane: number) {
        const c = this.pasting!
        const [lo, hi] = clipRange(c)
        const v = Math.round((lane - clipCenter(c)) / this.laneStep) * this.laneStep
        return Math.min(this.maxLane - hi, Math.max(-this.maxLane - lo, v))
    }
    confirmPaste(tick: number, laneOffset: number) {
        const c = this.pasting
        if (!c) return
        let ids: number[] = []
        this.edit('Paste', (d) => (ids = pasteClip(d, c, tick, laneOffset, this.layer)))
        this.pasting = undefined
        this.select(ids)
        this.emit('clip')
    }

    // ---- layers ---------------------------------------------------------

    addLayer(name: string) {
        const unique = uniqueName(name.trim() || 'layer', this.score.layers.map((l) => l.name))
        this.edit('Create layer', (d) => (d.layers = [...d.layers, { key: crypto.randomUUID().slice(0, 8), name: unique, speed: '', hidden: false }]))
        return this.score.layers.length - 1
    }
    patchLayer(i: number, change: { name?: string; speed?: string; hidden?: boolean }) {
        if (change.name !== undefined) {
            const others = this.score.layers.filter((_, j) => j !== i).map((l) => l.name)
            change = { ...change, name: uniqueName(change.name.trim() || 'layer', others) }
        }
        const layers = this.score.layers.map((l, j) => (j === i ? { ...l, ...change } : l))
        // Visibility is only a view flag, so it stays out of the undo history
        if (change.hidden !== undefined) this.show({ ...this.score, layers })
        else this.edit('Change layer', (d) => (d.layers = layers))
        this.emit('view')
    }
    moveLayer(i: number, by: 1 | -1) {
        const j = i + by
        if (j < 0 || j >= this.score.layers.length) return
        this.edit('Move layer', (d) => {
            const layers = [...d.layers]
            ;[layers[i], layers[j]] = [layers[j], layers[i]]
            d.layers = layers
            for (const o of d.objs.values())
                if (isGrouped(o) && (o.layer === i || o.layer === j)) d.patch<Obj>(o, { layer: o.layer === i ? j : i })
        })
        if (this.layer === i) this.layer = j
        else if (this.layer === j) this.layer = i
        this.emit('view')
    }
    /** Deletes a layer, moving its objects to the layer above when merging. */
    dropLayer(i: number, merge: boolean) {
        if (this.score.layers.length < 2 || (merge && i === 0)) return
        this.edit(merge ? 'Merge layer' : 'Delete layer', (d) => {
            for (const id of [...d.objs.keys()]) {
                // Deleting the start of a hold has taken the rest of it along
                const o = d.objs.get(id)
                if (!o || !isGrouped(o)) continue
                if (o.layer === i && !merge) d.remove(o.id)
                else if (o.layer >= i) d.patch<Obj>(o, { layer: o.layer === i ? i - 1 : o.layer - 1 })
            }
            d.layers = d.layers.filter((_, j) => j !== i)
        })
        this.emit('view')
    }
    moveToLayer(layer: number) {
        const all = this.selected.filter(isGrouped)
        this.edit('Change layer', (d) => {
            d.ungroupPartial(all.map((o) => o.id))
            for (const o of all) d.patch<Obj>(d.objs.get(o.id)!, { layer })
        })
    }

    // ---- tempo tools ----------------------------------------------------

    /** Doubles or halves one tempo and stretches its section so that nothing moves in time. */
    scaleBpm(id: number, factor: 2 | 0.5) {
        const b = this.score.objs.get(id)
        if (b?.kind !== 'bpm') return
        const next = this.timing.bpms.find((x) => x.tick > b.tick)
        const from = b.tick
        const to = next?.tick ?? Infinity
        const map = (t: number) =>
            t <= from ? t : t >= to ? t + (to - from) * (factor - 1) : from + (t - from) * factor
        this.edit('Change tempo', (d) => {
            for (const o of d.objs.values()) if (o.kind !== 'sig') d.patch<Obj>(o, { tick: Math.round(map(o.tick)) })
            d.patch<Obj>(d.objs.get(id)!, { bpm: b.bpm * factor })
        })
    }
    /** The tempo that fits `beats` beats between two ticks. */
    estimateBpm(from: number, to: number, beats: number) {
        return (beats * 60) / (this.timing.toSec(to) - this.timing.toSec(from))
    }
    applyBpm(from: number, to: number, beats: number) {
        const old = this.timing
        const bpm = this.estimateBpm(from, to, beats)
        const end = from + beats * 480
        const after = old.bpmAt(to).bpm
        this.edit('Estimate BPM', (d) => {
            for (const o of [...d.objs.values()]) {
                if (o.kind === 'sig') continue
                if (o.kind === 'bpm' && o.tick >= from && o.tick <= to && o.tick > 0) {
                    d.objs.delete(o.id)
                    continue
                }
                if (o.tick >= to) d.patch<Obj>(o, { tick: o.tick + end - to })
                else if (o.tick > from) {
                    const t = from + ((old.toSec(o.tick) - old.toSec(from)) * bpm * 480) / 60
                    d.patch<Obj>(o, { tick: Math.min(end - 1, old.snap(t, settings.division)) })
                }
            }
            const first = [...d.objs.values()].find((o) => o.kind === 'bpm' && o.tick === from)
            if (first) d.patch<Obj>(first, { bpm })
            else d.add({ kind: 'bpm', tick: from, lane: DEFAULT_LANE.bpm, bpm } as NewObj)
            d.add({ kind: 'bpm', tick: end, lane: DEFAULT_LANE.bpm, bpm: after } as NewObj)
            for (const h of d.holds.keys()) d.touchHold(h)
        })
        return bpm
    }
}

const uniqueName = (name: string, taken: string[]) => {
    let out = name
    for (let i = 1; taken.includes(out); i++) out = `${name} (${i})`
    return out
}

const sameScore = (a: Score, b: Score) => {
    if (a.life !== b.life || a.musicOffset !== b.musicOffset || a.layers !== b.layers) return false
    if (a.objs.size !== b.objs.size || a.holds.size !== b.holds.size) return false
    for (const [id, o] of b.objs) {
        const x = a.objs.get(id) as Record<string, unknown> | undefined
        if (x === (o as unknown)) continue
        if (!x || Object.entries(o).some(([k, v]) => x[k] !== v)) return false
    }
    return true
}
