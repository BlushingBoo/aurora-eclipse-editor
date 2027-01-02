import { Editor, PickMode } from '../editor/editor'
import { applyMod, giveSounds, Mod, RESET_MODS, STEPPING_MODS } from '../editor/mods'
import { isGrouped, isTiming, NewObj, Note, Obj, Score } from '../model/types'
import { settings } from '../store/settings'
import { Press, watchPresses } from '../ui/fingers'
import { Box, Ghost, MAX_ZOOM, MIN_ZOOM, TimelineView, zoomStep } from './view'

interface Finger {
    x: number
    y: number
}
interface Spot {
    tick: number
    lane: number
}

type Drag =
    /** `gutter`: only a box can come of it, and a tap still puts the cursor there. */
    | { kind: 'pending'; hit?: Obj; gutter?: boolean }
    | { kind: 'move'; base: Score; anchor: number; from: Spot }
    | { kind: 'box'; box: Box; mode: PickMode; mods: Mod[] }
    | { kind: 'place' }
    | { kind: 'hold'; from: Spot; mods: Mod[] }
    | { kind: 'paste'; from: Spot }
    | { kind: 'cursor' }
    /** On a gutter: a tap puts the cursor there, a drag moves the chart along with the finger. */
    | { kind: 'scroll'; y: number; moved: boolean }
    | { kind: 'done' }

export interface Hooks {
    /** Opens the value editor of an object at a screen position. */
    editObject(id: number, x: number, y: number): void
    contextMenu(x: number, y: number): void
    /** The playhead was moved by hand. */
    seek(tick: number): void
    /** A finger or the mouse is at this tick, where the song should be heard. */
    hear(tick: number): void
    /** Something was tapped while a modifier was held. With `keep` it did nothing to it, so one that waits for the next note still does. */
    modUsed(keep?: boolean): void
    message(key: string): void
}

const PICKS: [Mod, PickMode][] = [
    ['sel-add', 'add'], ['sel-toggle', 'toggle'], ['sel-remove', 'remove'], ['sel-group', 'families'], ['sel-group-toggle', 'toggle-families'],
]
const SLOP = 8
const DOUBLE_TAP = 320
/** What a mouse wheel scrolls at least with each notch, in pixels. */
const NOTCH = 40
/** A second finger often lands a little later, and scrolling should stay silent. */
const HEAR_AFTER = 110

/**
 * One finger (or the left button) edits, or scrolls when it is on a gutter. Two
 * scroll as well, or zoom when they spread. Tapping a gutter twice brings up a map on
 * which the next drag races through the whole chart, as do three fingers. Nothing is
 * committed before the finger lifts, so a second finger can still turn the
 * gesture into a scroll without leaving a note behind. While something is active that
 * selects or resets, a box can begin on a gutter too, and a second finger on the other gutter
 * scrolls without ending the box.
 */
export class TimelineInput {
    private fingers = new Map<number, Finger>()
    private primary?: number
    private start: Finger = { x: 0, y: 0 }
    private last: Finger = { x: 0, y: 0 }
    private drag?: Drag
    private touch = false
    private ctrl = false
    private alt = false
    private pinch?: { y0: number; y: number; apart: Finger; gap0: number; mode: '' | 'scroll' | 'zoom'; zoom: number; anchorTick: number }
    /** The finger that scrolls while another one draws a box. */
    private aside?: { id: number; y: number }
    /** The map is up and waits for the drag that it is meant for. */
    private mapped = false
    private gutterTap = { time: -Infinity, y: 0, cursor: 0 }
    /** On the map. `shift` evens out the jump of their middle when one comes or goes. */
    private racing?: {
        y0: number
        y: number
        shift: number
        speed: number
        end: number
        moved?: boolean
        second?: boolean
        /** Grabbed by its bar, so the view is always at the finger. */
        direct?: boolean
    }
    private velocity = 0
    private lastTap = { time: 0, id: -1 }
    private frame = 0
    private moveTime = 0
    /** Steps already given by a key press to the object under the mouse. */
    stepped = new Set<string>()
    pasteLane = 0
    pasteTick = 0

    constructor(private view: TimelineView, private editor: Editor, private hooks: Hooks) {
        const c = view.canvas
        watchPresses(c, { down: (e) => this.down(e), move: (e) => this.move(e), up: (e, cancelled) => this.up(e, cancelled) })
        c.addEventListener('pointerleave', () => {
            view.hover = undefined
            view.invalidate()
        })
        c.addEventListener('wheel', (e) => this.wheel(e), { passive: false })
        c.addEventListener('contextmenu', (e) => e.preventDefault())
        // Chrome moves touches near the edge to the button next door unless the canvas takes clicks too
        c.addEventListener('click', () => {})
        editor.on((t) => {
            if (t === 'clip') {
                this.pasteTick = this.editor.timing.snap(this.editor.cursor, settings.division)
                this.pasteLane = 0
                this.refreshPaste()
            }
            if (t === 'mods' && this.boxing) this.update(this.last)
        })
        for (const type of ['keydown', 'keyup'] as const)
            addEventListener(type, (e) => {
                if (!this.boxing) return
                this.readKeys(e)
                this.update(this.last)
            })
    }
    /** A box is being drawn, and what is active when it ends decides what it does. */
    get boxing() {
        return this.drag?.kind === 'box' && settings.boxMods === 'end'
    }
    private readKeys(e: Pick<Press, 'ctrlKey' | 'metaKey' | 'altKey'>) {
        this.ctrl = e.ctrlKey || e.metaKey
        this.alt = e.altKey
    }

    private point(e: Press | WheelEvent): Finger {
        const r = this.view.canvas.getBoundingClientRect()
        return { x: e.clientX - r.left, y: e.clientY - r.top }
    }
    private spot(p: Finger): Spot {
        const { timing } = this.editor
        return {
            tick: timing.snap(Math.max(0, this.view.tickAt(p.y)), settings.division),
            lane: this.editor.snapLane(this.view.laneAt(p.x)),
        }
    }
    hovered() {
        return this.touch || !this.view.hover ? undefined : this.view.hit(this.last.x, this.last.y, false)
    }

    /** The object that the mouse button or a finger is held on, unless it is being dragged. */
    pressedOn() {
        return this.drag?.kind === 'pending' && this.drag.hit && isGrouped(this.drag.hit) ? this.drag.hit : undefined
    }

    private down(e: Press) {
        const p = this.point(e)
        const { drag, view } = this
        if (drag?.kind === 'scroll' && this.fingers.size === 1 && view.gutterSide(p.x) * view.gutterSide(this.start.x) < 0) {
            // One gutter scrolls while a tap on the other puts the cursor there. Not a gesture of two
            drag.moved = true
            return this.seekTo(p)
        }
        if (this.fingers.size === 1 && !this.aside && (drag?.kind === 'box' || (drag?.kind === 'pending' && !drag.hit)) && this.selecting) {
            const side = view.gutterSide(p.x)
            if (side && side !== view.gutterSide(this.start.x)) {
                // The box begins where the finger came down, not where the chart has moved by the time it is big enough to see
                if (drag.kind === 'pending') this.beginBox(this.last)
                this.aside = { id: e.pointerId, y: p.y }
                return
            }
        }
        this.touch = e.pointerType === 'touch'
        this.heard = undefined
        this.pressed = performance.now()
        this.velocity = 0
        cancelAnimationFrame(this.frame)
        this.fingers.set(e.pointerId, p)
        ;(document.activeElement as HTMLElement | null)?.blur?.()

        if (this.racing) return this.steadyRace()
        if (this.mapped) {
            this.start = p
            this.beginRace()
            // On the bar itself it jumps right there, anywhere else it scrolls from where it is
            if (!view.onMapBar(p.x)) return
            this.racing!.direct = this.racing!.moved = true
            return this.updateRace()
        }
        if (this.fingers.size >= 3) {
            this.cancel()
            return this.beginRace()
        }
        if (this.fingers.size === 2) {
            this.cancel()
            this.beginPinch()
            return
        }
        if (e.button === 1) {
            const hit = this.view.hit(p.x, p.y, false)
            if (!hit && !this.view.playing) this.seekTo(p)
            if (hit) this.editor.selectFamily(hit.id, e.ctrlKey || e.metaKey)
            this.drag = { kind: 'done' }
            return
        }
        if (e.button === 2) {
            this.drag = { kind: 'done' }
            if (this.editor.pasting) return this.editor.cancelPaste()
            const hit = this.view.hit(p.x, p.y, false)
            if (this.editor.activeTool === 'select') {
                if (hit && !this.editor.sel.has(hit.id)) this.editor.select([hit.id])
                this.hooks.contextMenu(e.clientX, e.clientY)
            } else if (hit) this.editor.apply([hit.id], ['delete'])
            return
        }
        this.primary = e.pointerId
        this.start = this.last = p
        this.readKeys(e)
        this.begin(p)
        this.autoScroll()
    }

    /** How presses pick things now, unless they simply select. Taps and boxes follow the same rule. */
    private pickMode(box: boolean): PickMode | undefined {
        const { mods } = this.editor
        // The keys are MMW4A's
        if (this.alt) return 'remove'
        if (this.ctrl) return box ? 'add' : 'toggle'
        return PICKS.find(([m]) => mods.has(m))?.[1]
    }
    /** Something is active for what is already there: any choice of the selection button, that button itself or the reset of another one. */
    private get selecting() {
        const { editor } = this
        return editor.selectHeld || editor.picking || !!this.pickMode(true) || [...editor.mods].some((m) => RESET_MODS.has(m))
    }
    private beginBox(p: Finger) {
        const t = this.view.tickAt(this.start.y)
        this.drag = { kind: 'box', ...this.boxMods(), box: { x0: this.start.x, x1: p.x, tick0: t, tick1: t } }
    }
    private boxMods(): { mode: PickMode; mods: Mod[] } {
        const mode = this.pickMode(true)
        return { mode: mode ?? 'replace', mods: mode ? [] : this.editor.editMods }
    }
    private begin(p: Finger) {
        const { editor, view } = this
        const gutter = view.inGutter(p.x)
        const tap = this.gutterTap
        if (gutter && performance.now() - tap.time < DOUBLE_TAP && Math.abs(p.y - tap.y) < 30) {
            // The first tap moved the cursor, which nobody wanted then
            this.hooks.seek(tap.cursor)
            tap.time = -Infinity
            this.showMap(view.last)
            this.mapped = true
            this.beginRace()
            this.racing!.second = true
            return
        }
        tap.cursor = editor.cursor
        if (view.onHandle(p.x, p.y, this.touch)) {
            this.drag = { kind: 'cursor' }
            return
        }
        if (gutter && this.selecting && !editor.pasting) {
            if (editor.selectHeld) editor.selectUsed = true
            this.drag = { kind: 'pending', gutter }
            return
        }
        if (gutter) {
            this.drag = { kind: 'scroll', y: p.y, moved: false }
            this.moveTime = performance.now()
            return
        }
        if (editor.selectHeld) editor.selectUsed = true
        if (editor.pasting) {
            const s = this.spot(p)
            this.drag = { kind: 'paste', from: s }
            this.previewPaste(p)
            return this.hear(this.pasteTick)
        }
        const hit = view.hit(p.x, p.y, this.touch)
        this.drag = { kind: 'pending', hit }
        if (hit || this.pickMode(true) || editor.picking) return
        if (editor.activeTool === 'select') {
            // Like MMW4A, a click moves the cursor right away, even when it turns into a box
            if (!this.touch && !view.playing && !editor.mods.size) this.seekTo(p)
            return
        }
        if (editor.tool === 'hold') this.drag = { kind: 'hold', from: this.spot(p), mods: editor.editMods }
        else this.drag = { kind: 'place' }
        this.previewPlace(p)
        this.hear(this.spot(p).tick)
    }

    private seekTo(p: Finger) {
        const { tick } = this.spot(p)
        this.hooks.seek(tick)
        this.hear(tick)
    }

    private heard?: number
    private pressed = 0
    private hearTimer?: ReturnType<typeof setTimeout>
    /** Once for every tick that a press comes to. */
    private hear(tick: number) {
        if (tick === this.heard) return
        this.heard = tick
        clearTimeout(this.hearTimer)
        const wait = this.touch && this.fingers.size ? this.pressed + HEAR_AFTER - performance.now() : 0
        this.hearTimer = wait > 0 ? setTimeout(() => this.hearNow(), wait) : undefined
        if (wait <= 0) this.hooks.hear(tick)
    }
    private hearNow() {
        if (this.hearTimer === undefined) return
        clearTimeout(this.hearTimer)
        this.hearTimer = undefined
        this.hooks.hear(this.heard!)
    }

    private move(e: Press) {
        const p = this.point(e)
        if (e.pointerType === 'mouse' && !this.fingers.size) {
            this.last = p
            this.readKeys(e)
            const gutter = this.view.inGutter(p.x)
            this.view.hover = gutter ? undefined : this.spot(p)
            const hit = !gutter && this.view.hit(p.x, p.y, false)
            this.view.canvas.style.cursor = gutter ? (this.selecting && !this.editor.pasting ? 'default' : 'ns-resize') : hit ? 'pointer' : this.editor.activeTool === 'select' || this.editor.picking ? 'default' : 'crosshair'
            if (this.editor.pasting) this.previewPaste(p)
            this.stepped.clear()
            return this.view.invalidate()
        }
        if (this.aside?.id === e.pointerId) {
            this.view.scrollBy(p.y - this.aside.y)
            this.aside.y = p.y
            return this.update(this.last)
        }
        if (!this.fingers.has(e.pointerId)) return
        this.fingers.set(e.pointerId, p)
        if (this.racing) return this.updateRace()
        if (this.pinch) return this.updatePinch()
        if (e.pointerId !== this.primary) return
        this.last = p
        if (this.boxing) this.readKeys(e)
        this.update(p)
    }

    private update(p: Finger): void {
        const { editor, view, drag } = this
        if (!drag) return
        const far = Math.hypot(p.x - this.start.x, p.y - this.start.y) > (this.touch ? SLOP : drag?.kind === 'pending' && !drag.hit ? 10 : 4)
        switch (drag.kind) {
            case 'pending': {
                if (!far) return
                const { hit } = drag
                if (hit) {
                    // Modifiers are for taps and boxes. Here they only decide, as in MMW4A, whether the selection comes along
                    const mode = this.pickMode(true)
                    if (!editor.sel.has(hit.id)) editor.select([hit.id], mode === 'toggle' ? 'add' : mode === 'remove' ? 'replace' : mode)
                    if (editor.mods.size) this.hooks.modUsed(true)
                    this.drag = {
                        kind: 'move',
                        base: editor.score,
                        anchor: hit.id,
                        from: { tick: view.tickAt(this.start.y), lane: view.laneAt(this.start.x) },
                    }
                    view.moving = true
                    this.heard = hit.tick
                } else this.beginBox(p)
                return this.update(p)
            }
            case 'move': {
                const next = editor.moved(drag.base, editor.sel, drag.anchor, view.tickAt(p.y) - drag.from.tick, view.laneAt(p.x) - drag.from.lane)
                if (next !== editor.score) editor.show(next)
                this.hear(editor.score.objs.get(drag.anchor)!.tick)
                // The row and column of a single object, as when placing one. With several there is no one place to show
                const o = editor.sel.size === 1 && editor.score.objs.get(drag.anchor)
                view.ghost = o ? { objs: [], holds: [], tick: o.tick, lane: o.lane } : undefined
                break
            }
            case 'box':
                drag.box = { ...drag.box, x1: p.x, tick1: view.tickAt(p.y) }
                if (this.boxing) Object.assign(drag, this.boxMods())
                view.box = drag.box
                view.boxMode = drag.mode
                // Shows what will be selected before the finger lifts
                view.preview = drag.mods.length ? undefined : editor.picked(view.inBox(drag.box), drag.mode)
                break
            case 'place':
            case 'hold':
                this.previewPlace(p)
                this.hear(this.spot(p).tick)
                break
            case 'paste':
                this.previewPaste(p)
                this.hear(this.pasteTick)
                break
            case 'scroll':
                if (!drag.moved && !far) return
                drag.moved = view.scrolling = true
                this.follow(p.y - drag.y)
                drag.y = p.y
                break
            case 'cursor':
                this.seekTo(p)
                break
        }
        view.invalidate()
    }

    private up(e: Press, cancelled = false) {
        if (this.aside?.id === e.pointerId) return void (this.aside = undefined)
        const known = this.fingers.delete(e.pointerId)
        if (this.racing) {
            if (this.fingers.size) return this.steadyRace()
            const { moved, second } = this.racing
            this.racing = undefined
            // The second tap only brings the map up. Then one drag uses it, and a mere tap puts it away
            if (this.mapped && second && !moved && !cancelled) return
            // The cursor comes along, or playing would jump back to where the race began
            const name = moved || second || cancelled ? undefined : this.view.mapName(this.start.x, this.start.y)
            if (name !== undefined) {
                this.view.scrollTo(name)
                this.hooks.seek(name)
            }
            if (moved) this.hooks.seek(this.editor.timing.snap(this.view.place, settings.division))
            return this.hideMap()
        }
        if (this.pinch) {
            if (!this.fingers.size) {
                const fling = this.pinch.mode === 'scroll' && performance.now() - this.moveTime < 60
                this.pinch = undefined
                if (fling) this.fling()
            }
            return
        }
        if (!known || e.pointerId !== this.primary) return
        this.primary = undefined
        const { drag, view } = this
        if (cancelled || !drag) return this.cancel()
        if (this.boxing) {
            this.readKeys(e)
            Object.assign(drag, this.boxMods())
        }
        this.drag = undefined
        view.moving = view.scrolling = false
        this.finish(drag, e)
        this.hearNow()
        this.view.box = this.view.preview = undefined
        if (!this.editor.pasting) this.view.ghost = undefined
        this.view.invalidate()
    }

    private finish(drag: Drag, e: Press) {
        const { editor, view } = this
        const p = this.last
        switch (drag.kind) {
            case 'pending':
                if (drag.gutter) {
                    this.tappedGutter()
                    return this.seekTo(p)
                }
                return this.tap(drag.hit, e)
            case 'move': {
                const next = editor.score
                if (next !== drag.base) {
                    editor.score = drag.base
                    editor.commit('Move', drag.base, next)
                }
                return
            }
            case 'box': {
                const ids = view.inBox(drag.box)
                if (drag.mods.length) {
                    this.hooks.modUsed()
                    editor.apply(ids, drag.mods)
                } else {
                    if (drag.mode !== 'replace') this.hooks.modUsed()
                    editor.select(ids, drag.mode)
                }
                return
            }
            case 'place': {
                const s = this.spot(p)
                if (editor.mods.size) this.hooks.modUsed()
                switch (editor.tool) {
                    case 'tap':
                        return editor.placeTap(s.tick, s.lane)
                    case 'tick':
                        if (!editor.placeTick(s.tick, s.lane)) this.hooks.message('web_no_hold')
                        return
                    case 'bpm':
                    case 'sig':
                    case 'wp':
                        return this.hooks.editObject(editor.placeTiming(editor.tool, s.tick, s.lane), e.clientX, e.clientY)
                    default:
                        return editor.placeModifier(editor.tool, s.tick, s.lane)
                }
            }
            case 'hold':
                if (editor.mods.size) this.hooks.modUsed()
                return editor.placeHold(drag.from, this.spot(p), drag.mods)
            case 'scroll':
                if (!drag.moved) {
                    this.tappedGutter()
                    return this.seekTo(p)
                }
                if (this.touch && performance.now() - this.moveTime < 60) this.fling()
                return
            case 'cursor':
                if (Math.abs(p.y - this.start.y) < SLOP) this.tappedGutter()
                return
            case 'paste':
                this.previewPaste(p)
                return editor.confirmPaste(this.pasteTick, this.pasteLane)
        }
    }

    private tap(hit: Obj | undefined, e: Press) {
        const { editor } = this
        const now = performance.now()
        if (!hit) {
            if (editor.mods.size || this.ctrl || this.alt) return
            if (editor.sel.size) editor.select([])
            this.seekTo(this.last)
            return
        }
        const mode = this.pickMode(false)
        if (mode) {
            this.hooks.modUsed()
            return editor.select([hit.id], mode)
        }
        const mods = editor.editMods.filter((m) => !STEPPING_MODS.has(m) || !this.stepped.has(m + hit.id))
        if (editor.editMods.length) {
            this.hooks.modUsed()
            if (mods.length) editor.apply([hit.id], mods)
            return
        }
        if (this.lastTap.id === hit.id && now - this.lastTap.time < DOUBLE_TAP) {
            this.lastTap.id = -1
            editor.select([hit.id])
            return this.hooks.editObject(hit.id, e.clientX, e.clientY)
        }
        this.lastTap = { time: now, id: hit.id }
        editor.select([hit.id])
        this.hear(hit.tick)
    }

    /** Drops the current gesture and undoes what it was showing. */
    cancel() {
        clearTimeout(this.hearTimer)
        this.hearTimer = undefined
        if (this.drag?.kind === 'move') this.editor.show(this.drag.base)
        if (this.mapped) {
            this.racing = undefined
            this.hideMap()
        }
        this.view.moving = this.view.scrolling = false
        this.drag = this.aside = undefined
        this.primary = undefined
        this.view.box = this.view.preview = undefined
        if (!this.editor.pasting) this.view.ghost = undefined
        this.view.invalidate()
    }
    get busy() {
        return this.mapped || (!!this.drag && this.drag.kind !== 'done')
    }

    // ---- ghosts ---------------------------------------------------------

    private previewPlace(p: Finger) {
        const { editor, view, drag } = this
        if (view.hit(p.x, p.y, false) && drag?.kind === 'place' && !this.touch) view.ghost = undefined
        const s = this.spot(p)
        const base = { layer: editor.layer, sub: 0, marker: 0, comment: '', width: 1 }
        const note = (at: Spot, role: Note['role'], mods: Mod[]) => {
            const o = { kind: 'note', role, flick: 'none', step: 'normal', hold: role === 'tap' ? 0 : -1, ...at, ...base, shorten: 0, sfx: 0, connSfx: 0, invertSim: false }
            return this.dressed(o as unknown as NewObj, mods) as Note
        }
        let objs: Obj[] = []
        const holds: Ghost['holds'] = []
        if (drag?.kind === 'hold') {
            const [a, b] = [note(drag.from, 'start', drag.mods), note(s, 'end', editor.editMods)]
            holds.push([a, b])
            objs = a.tick === b.tick && a.lane === b.lane ? [a] : [a, b]
        } else if (editor.tool === 'tap') objs = [note(s, 'tap', editor.editMods)]
        else if (editor.tool === 'tick') objs = [note(s, 'mid', editor.editMods)]
        else {
            const o =
                editor.tool === 'speed' ? { kind: 'speed', ...s, ...base, speed: 1, ease: false, add: false }
                : editor.tool === 'skip' ? { kind: 'skip', ...s, ...base, skip: 1, product: false, late: false }
                : editor.tool === 'nhider' || editor.tool === 'chider' ? { kind: 'hider', ...s, ...base, connector: editor.tool === 'chider', opacity: 100, ease: false, mult: false }
                : editor.tool === 'bpm' ? { kind: 'bpm', ...s, bpm: editor.timing.bpmAt(s.tick).bpm }
                : editor.tool === 'sig' ? { kind: 'sig', lane: s.lane, tick: editor.timing.measureToTick(editor.timing.measureAt(s.tick)), num: 4, den: 4 }
                : { kind: 'wp', ...s, name: '…' }
            objs = [this.dressed(o as NewObj, editor.editMods)]
        }
        view.ghost = { objs, holds, tick: s.tick, lane: s.lane }
    }
    /** What an object looks like once the held modifiers are on it. */
    private dressed(o: NewObj, mods: Mod[]): Obj {
        const objs = new Map<number, Obj>([[-1, { ...o, id: -1 } as Obj]])
        const box = {
            objs,
            holds: new Map(),
            note: (id: number) => objs.get(id) as Note,
            patch: (x: Obj, c: Partial<Obj>) => (objs.set(-1, { ...x, ...c } as Obj), objs.get(-1)),
        }
        for (const m of mods) if (m !== 'delete' && !isTiming(objs.get(-1)!)) applyMod(box as never, -1, m)
        if (o.kind === 'note') giveSounds(box as never, -1, mods)
        return objs.get(-1)!
    }

    private previewPaste(p: Finger) {
        const s = this.spot(p)
        this.pasteTick = s.tick
        this.pasteLane = this.editor.pasteOffset(this.view.laneAt(p.x))
        this.refreshPaste()
    }
    private refreshPaste() {
        const { editor, view } = this
        const c = editor.pasting
        if (!c) view.ghost = undefined
        else {
            const objs = c.objs.map((o) => ({ ...o, tick: o.tick + this.pasteTick, lane: o.lane + this.pasteLane, layer: editor.layer }))
            const by = new Map(objs.map((o) => [o.id, o as Note]))
            const holds: Ghost['holds'] = []
            for (const h of c.holds) {
                const solid = [h.start, ...h.mids, h.end].map((id) => by.get(id)!).filter((n) => n.step !== 'skip')
                for (let i = 0; i + 1 < solid.length; i++) holds.push([solid[i], solid[i + 1]])
            }
            view.ghost = { objs, holds, tick: this.pasteTick }
        }
        view.invalidate()
    }

    // ---- scrolling ------------------------------------------------------

    private get apart(): Finger {
        const [a, b] = [...this.fingers.values()]
        return { x: b.x - a.x, y: b.y - a.y }
    }
    private get gap() {
        const { x, y } = this.apart
        return Math.max(20, Math.hypot(x, y))
    }
    private beginPinch() {
        const y = this.middle
        this.pinch = { y0: y, y, apart: this.apart, gap0: this.gap, mode: '', zoom: settings.zoom, anchorTick: this.view.tickAt(y) }
        this.moveTime = performance.now()
    }
    /** Two fingers either scroll or zoom, decided once per gesture so they never mix. */
    private updatePinch() {
        const s = this.pinch!
        if (this.fingers.size < 2) return
        const [y, gap] = [this.middle, this.gap]
        if (!s.mode) {
            // How far the fingers moved against each other, in whatever direction they lie
            const { x: dx, y: dy } = this.apart
            const spread = Math.hypot(dx - s.apart.x, dy - s.apart.y)
            const travel = Math.abs(y - s.y0)
            // Moving only one of the two fingers is a pinch too: the gap then changes twice as fast as the middle
            const zooming = spread > travel * 1.5
            // Switched off long ago or by accident, it would just seem broken
            if (!settings.pinchZoom && zooming && spread > 40 && !this.pinchTold) {
                this.pinchTold = true
                this.hooks.message('web_pinch_off')
            }
            if (settings.pinchZoom && spread > 20 && zooming) {
                s.mode = 'zoom'
                s.gap0 = gap
                s.anchorTick = this.view.tickAt(y)
            } else if (travel > 6 && !(settings.pinchZoom && zooming)) s.mode = 'scroll'
        }
        if (s.mode === 'zoom') this.zoomTo((s.zoom * gap) / s.gap0, y, s.anchorTick)
        else if (s.mode) {
            this.follow(y - s.y)
            s.y = y
        }
    }
    private pinchTold = false
    /** Moves the chart along with a finger. */
    private follow(dy: number) {
        const now = performance.now()
        this.view.scrollBy(dy)
        this.velocity = this.velocity * 0.6 + (dy / Math.max(1, now - this.moveTime)) * 0.4
        this.moveTime = now
    }
    private get middle() {
        const all = [...this.fingers.values()]
        return all.reduce((sum, f) => sum + f.y, 0) / all.length
    }
    private tappedGutter() {
        Object.assign(this.gutterTap, { time: performance.now(), y: this.start.y })
    }
    private showMap(end: number) {
        this.view.map = { end }
        this.view.canvas.classList.add('mapped')
        this.view.invalidate()
    }
    private hideMap() {
        this.mapped = false
        this.view.map = undefined
        this.view.canvas.classList.remove('mapped')
        this.view.invalidate()
    }
    private beginRace() {
        this.pinch = undefined
        const y = this.middle
        const end = Math.max(this.view.last, this.view.scroll)
        // Several fingers cannot get their middle to the very edge
        this.racing = { y0: y, y, shift: 0, speed: this.view.raceSpeed(y, end, this.view.height * 0.15), end }
    }
    private steadyRace() {
        const r = this.racing!
        r.shift = r.y - this.middle
    }
    private updateRace() {
        const { view } = this
        const r = this.racing!
        const y = this.middle + r.shift
        if (!r.moved && Math.abs(y - r.y0) < SLOP) return
        const from = r.moved ? r.y : r.y0
        r.y = y
        r.moved = true
        this.showMap(r.end)
        if (r.direct) view.raceToMap(y, r.end)
        else view.race((from - y) * r.speed, r.end)
    }
    zoomTo(zoom: number, y = this.view.anchorY, tick = this.view.tickAt(y)) {
        const following = this.view.playing && settings.followCursor && Math.abs(this.view.y(this.editor.cursor) - this.view.anchorY) < 40
        settings.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(zoom * 100) / 100))
        // Zooming in the middle of playback must not push the view off the cursor
        if (following) return this.view.invalidate()
        this.view.putAt(tick, y)
    }
    private fling() {
        let t = performance.now()
        const step = (now: number) => {
            const dt = Math.min(40, now - t)
            t = now
            this.velocity *= Math.exp(-dt / 280)
            if (Math.abs(this.velocity) < 0.02) return
            this.view.scrollBy(this.velocity * dt)
            this.frame = requestAnimationFrame(step)
        }
        this.frame = requestAnimationFrame(step)
    }
    private wheel(e: WheelEvent) {
        e.preventDefault()
        const p = this.point(e)
        const delta = (e.deltaY || e.deltaX) * (e.deltaMode === 1 ? 24 : 1)
        if (e.ctrlKey || e.metaKey) {
            // A notch of a wheel is a step of 10%. Touchpads send many small bits, which zoom smoothly
            if (Math.abs(delta) < NOTCH) return this.zoomTo(settings.zoom * Math.exp(-delta / 500), p.y)
            return this.zoomTo(zoomStep(settings.zoom, delta < 0 ? 1 : -1), p.y)
        }
        this.view.scrollBy(-delta * (e.shiftKey ? 4 : 1))
        if (this.drag) this.update(this.last)
        else if (this.view.hover) {
            this.view.hover = this.spot(p)
            if (this.editor.pasting) this.previewPaste(p)
        }
    }
    /** Keeps scrolling while a drag rests near the top or bottom edge. */
    private autoScroll() {
        let t = performance.now()
        const step = (now: number) => {
            if (!this.busy) return
            const dt = Math.min(40, now - t)
            t = now
            const { drag } = this
            if (drag && drag.kind !== 'pending' && drag.kind !== 'place' && drag.kind !== 'scroll') {
                const edge = Math.min(48, this.view.height * 0.12)
                const { y } = this.last
                const push = y < edge ? edge - y : y > this.view.height - edge ? this.view.height - edge - y : 0
                if (push) {
                    this.view.scrollBy(push * dt * 0.012)
                    this.update(this.last)
                }
            }
            this.frame = requestAnimationFrame(step)
        }
        this.frame = requestAnimationFrame(step)
    }
}

/** Ids a freshly pressed modifier key acts on: the object under the mouse, else the selection. */
export const keyTargets = (editor: Editor, hovered?: Obj) =>
    hovered && isGrouped(hovered) ? [hovered.id] : [...editor.sel]
