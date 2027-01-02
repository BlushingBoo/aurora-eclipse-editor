import { Editor, PickMode } from '../editor/editor'
import { simlineIcon } from '../editor/mods'
import { gridStep, Timing } from '../model/tempo'
import {
    byTickLane, GroupedObj, Hider, isGrouped, isTiming, Note, Obj, holdInTime, outlineNeighbours, Score, Sfx, SpeedChange, TimeSkip,
} from '../model/types'
import { simlines } from '../model/write'
import { settings } from '../store/settings'
import { fitted, image, sprite } from './sprites'

export interface Box {
    x0: number
    x1: number
    tick0: number
    tick1: number
}
export interface Ghost {
    objs: Obj[]
    holds: [Note, Note][]
    /** Snapped row to highlight. */
    tick?: number
    lane?: number
}

/** As in MMW4A, time passes evenly up the screen, and it is the tempo that puts beats closer together or further apart. */
const PX_PER_SEC = 192
/** How many lanes the waveform would reach to each side at full volume, as MMW4A has it at a common width. */
const WAVE_LANES = 2.65
export const [MIN_ZOOM, MAX_ZOOM] = [0.1, 8]
/** The next full 10% from a zoom, for the wheel and the buttons. */
export const zoomStep = (zoom: number, way: -1 | 1) => (way > 0 ? Math.floor(zoom * 10 + 1.001) : Math.ceil(zoom * 10 - 1.001)) / 10
/** Room under the first line, enough for the cursor's marker. */
const START_MARGIN = 20
/** Room around the notes of a snapshot. */
const SNAPSHOT_PAD = 24
/** Space above and below the map. */
const MAP_PAD = 16
/** Colors of MMW4A's connector sprites. */
const CONNECTOR: Record<Sfx, string> = {
    0: 'rgb(135 255 119 / 0.39)',
    1: 'rgb(255 0 0 / 0.39)',
    2: 'rgb(238 163 0 / 0.39)',
    3: 'rgb(0 212 255 / 0.39)',
    4: 'rgb(184 126 255 / 0.39)',
}
const TIMING_COLOR = { wp: '#e8c95a', sig: '#7fd6c8', bpm: '#ff9ec4' }
const FONT = '"Noto Sans", "Noto Sans JP", "Noto Sans KR", system-ui, sans-serif'

/** Draws the lane field. Knows where things are on screen, but not what taps mean. */
export class TimelineView {
    readonly ctx: CanvasRenderingContext2D
    /** Set for a picture of a part of the chart, which has its own zoom and no gutters. */
    private zoom?: number
    width = 1
    height = 1
    private wanted = 0
    private dpr = 1
    box?: Box
    boxMode: PickMode = 'replace'
    /** The selection as it would be if the box ended here. */
    preview?: ReadonlySet<number>
    ghost?: Ghost
    hover?: { tick: number; lane: number }
    backgroundUrl?: string
    loudness?: { left: Float32Array; right: Float32Array; perSec: number }
    /** The people this chart is being edited with. */
    others: { name: string; color: string; tick: number; sel: ReadonlySet<number> }[] = []
    playing = false
    /**
     * The selection is being dragged. Until it is let go, everything stays where the tempos from before
     * put it: otherwise a tempo on the move would push the chart around under the finger.
     */
    get moving() {
        return !!this.still
    }
    set moving(v: boolean) {
        this.still = v ? this.editor.timing : undefined
    }
    private still?: Timing
    private get timing() {
        return this.still ?? this.editor.timing
    }
    /** A gutter is being dragged. */
    scrolling = false
    /** Several fingers are racing through the chart, up to this tick. */
    map?: { end: number }
    /** Where the names on the map were last drawn. */
    private mapNames: { tick: number; y: number; right: number }[] = []

    private rows: Obj[] = []
    private score?: Score
    private eased = new Map<number, string>()
    /** Spots with a glow, and what lies there: two things or more, or a relative speed change outside of any group. */
    private glows: { tick: number; lane: number; objs: GroupedObj[] }[] = []
    private pairs: [Note, Note][] = []
    /** The notes of every hold in the order of time. */
    private chains: Note[][] = []
    private outlines = new Map<Note, number>()
    private widths = new Map<string, number>()
    /** Everything that stays put while the chart scrolls: the background and the lanes. */
    private readonly base = document.createElement('canvas')
    private baseOf: unknown[] = []
    private queued = false

    constructor(readonly canvas: HTMLCanvasElement, readonly editor: Editor) {
        this.ctx = canvas.getContext('2d', { alpha: false })!
        for (const c of [canvas, this.base])
            c.addEventListener('contextrestored', () => {
                this.baseOf = []
                this.invalidate()
            })
        document.fonts?.addEventListener('loadingdone', () => {
            this.widths.clear()
            this.invalidate()
        })
    }

    // ---- geometry -------------------------------------------------------

    resize() {
        const r = this.canvas.getBoundingClientRect()
        const dpr = (this.dpr = Math.min(3, window.devicePixelRatio || 1))
        this.width = Math.max(1, r.width)
        this.height = Math.max(1, r.height)
        const [w, h] = [Math.round(this.width * dpr), Math.round(this.height * dpr)]
        if (w === this.canvas.width && h === this.canvas.height) return this.invalidate()
        // A new size empties the canvas, so it is filled again before anyone sees it
        this.canvas.width = w
        this.canvas.height = h
        this.draw()
    }
    /** Strip beside the lanes that the ruler lines reach into, as wide as a lane. */
    get gutter() {
        if (this.zoom) return 0
        const lane = settings.sublanes ? 2 : 1
        const sides = settings.gutters === 'both' ? 2 : 1
        return Math.round(Math.max(26, (this.width * lane) / (this.columns + lane * sides)))
    }
    get left() {
        return this.zoom ? 0 : settings.gutters === 'right' ? 0 : this.gutter
    }
    get right() {
        return this.width - (this.zoom || settings.gutters === 'left' ? 0 : this.gutter)
    }
    get center() {
        return (this.left + this.right) / 2
    }
    get anchorY() {
        return this.height * 0.75
    }
    /**
     * Tick at the anchor line, three quarters down the screen. At the start of the
     * chart it stays higher up, so the space before the first measure is not wasted.
     */
    get scroll() {
        return this.timing.toSec(this.wanted) < this.lowestSec ? this.lowest : this.wanted
    }
    set scroll(tick: number) {
        this.wanted = tick
    }
    /** The tick that the view is about: the anchor line, or the start once it has scrolled all the way down. */
    get place() {
        return this.scroll <= this.lowest + 1 ? 0 : this.scroll
    }
    private get lowest() {
        return this.timing.toTick(this.lowestSec)
    }
    private get lowestSec() {
        return (this.height - START_MARGIN - this.anchorY) / this.pxPerSec
    }
    /** The time at the anchor line. */
    private get scrollSec() {
        return Math.max(this.timing.toSec(this.wanted), this.lowestSec)
    }
    /** Where the chart or the song ends, whichever is later, with room to go on charting. */
    private get endSec() {
        return this.timing.toSec(Math.max(this.songEnd, this.rows[this.rows.length - 1]?.tick ?? 0)) + Math.max(4, (this.height / this.pxPerSec) * 0.75)
    }
    private get songEnd() {
        this.index()
        const { timing, score } = this.editor
        return this.loudness ? timing.toTick(this.loudness.left.length / this.loudness.perSec + score.musicOffset / 1000) : 0
    }
    /** The end of the song or the last note, whichever is later. */
    get last() {
        const song = this.songEnd
        for (let i = this.rows.length - 1; i >= 0; i--) if (this.rows[i].kind === 'note') return Math.max(song, this.rows[i].tick)
        return song
    }
    /** Whether a point is on a gutter, where a drag scrolls and a tap moves the cursor. */
    inGutter(x: number) {
        return this.gutterSide(x) !== 0
    }
    /** -1 on the left gutter, 1 on the right one. */
    gutterSide(x: number) {
        return x < this.left ? -1 : x > this.right ? 1 : 0
    }
    /** Whether a point is on the arrow of the cursor. */
    onHandle(x: number, y: number, touch: boolean) {
        const out = settings.gutters === 'left' ? this.left - x : x - this.right
        return out > -4 && out < (touch ? 40 : 24) && Math.abs(y - this.handleY) < (touch ? 20 : 11)
    }
    /**
     * How many seconds the map scrolls per pixel, for a drag that begins at `y`. One speed for
     * both directions, or the chart would seem to drag on one side of the finger. Both ends
     * should be in reach, except from so near an edge that it would get too fast to aim.
     */
    raceSpeed(y: number, end: number, margin: number) {
        const { scrollSec, lowestSec, height } = this
        const last = this.timing.toSec(end)
        const map = Math.max(0.001, last - lowestSec) / height
        const up = (last - scrollSec) / Math.max(1, y - margin)
        const down = (scrollSec - lowestSec) / Math.max(1, height - margin - y)
        return Math.min(map * 3, Math.max(map, up, down))
    }
    /** The bar on the map that stands for the whole chart. */
    private get mapBar() {
        return { x: 12, width: Math.min(72, Math.max(40, this.width * 0.13)) }
    }
    /** Whether a point is on that bar, with some room for a finger. */
    onMapBar(x: number) {
        const bar = this.mapBar
        return x <= bar.x + bar.width + 12
    }
    private mapY(tick: number, end: number) {
        const { timing } = this
        return this.height - MAP_PAD - (timing.toSec(Math.min(end, Math.max(0, tick))) / Math.max(0.001, timing.toSec(end))) * (this.height - MAP_PAD * 2)
    }
    /** The tick of the waypoint whose name on the map is at a point. */
    mapName(x: number, y: number) {
        const near = this.mapNames.filter((n) => x <= n.right && Math.abs(n.y - y) < 16)
        return near.sort((a, b) => Math.abs(a.y - y) - Math.abs(b.y - y))[0]?.tick
    }
    /** Scrolls by so many seconds, but not past the ends of the map. */
    race(seconds: number, end: number) {
        this.raceTo(this.scrollSec + seconds, end)
    }
    /** Scrolls to what is at a height on the map. */
    raceToMap(y: number, end: number) {
        this.raceTo(Math.min(1, Math.max(0, (this.height - MAP_PAD - y) / (this.height - MAP_PAD * 2))) * this.timing.toSec(end), end)
    }
    private raceTo(sec: number, end: number) {
        const { lowestSec, timing } = this
        this.scrollTo(timing.toTick(Math.min(Math.max(timing.toSec(end), lowestSec), Math.max(lowestSec, sec))))
    }
    private get pxPerSec() {
        return PX_PER_SEC * (this.zoom ?? settings.zoom)
    }
    /** Width of the smallest column on screen: a lane, or half of one. */
    get column() {
        return (this.right - this.left) / this.columns
    }
    private get columns() {
        const span = this.editor.maxLane * 2
        return settings.sublanes ? span * 2 + 1 : span + 1
    }
    /** Width between two whole lanes. */
    get laneWidth() {
        return settings.sublanes ? this.column * 2 : this.column
    }
    /** Base size of a note. MMW4A draws notes 1.75 columns wide. */
    get unit() {
        return Math.min(64, Math.max(20, this.column)) * settings.noteSize
    }
    x(lane: number) {
        return this.center + lane * this.laneWidth
    }
    y(tick: number) {
        return this.anchorY - (this.timing.toSec(tick) - this.scrollSec) * this.pxPerSec
    }
    laneAt(x: number) {
        return (x - this.center) / this.laneWidth
    }
    tickAt(y: number) {
        return this.timing.toTick(this.scrollSec + (this.anchorY - y) / this.pxPerSec)
    }
    /** Where the outline of a hold passes a skip mid. */
    outlineLane(n: Note) {
        if (n.step !== 'skip') return n.lane
        this.index()
        let lane = this.outlines.get(n)
        if (lane === undefined) this.outlines.set(n, (lane = this.findOutline(n)))
        return lane
    }
    private findOutline(n: Note) {
        const around = outlineNeighbours(this.editor.score, n)
        if (!around) return n.lane
        const [a, b] = around
        const t = this.editor.timing
        const [ta, tb] = [t.toSec(a.tick), t.toSec(b.tick)]
        return tb === ta ? a.lane : a.lane + ((b.lane - a.lane) * (t.toSec(n.tick) - ta)) / (tb - ta)
    }
    scrollTo(tick: number) {
        this.scroll = tick
        this.invalidate()
    }
    /** Moves the chart down by so many pixels. */
    scrollBy(px: number) {
        this.scrollTo(this.timing.toTick(this.scrollSec + px / this.pxPerSec))
    }
    /** Scrolls so that a tick is at a height. */
    putAt(tick: number, y: number) {
        this.scrollTo(this.timing.toTick(this.timing.toSec(tick) - (this.anchorY - y) / this.pxPerSec))
    }
    /** Brings a tick on screen only if it is not there already. */
    reveal(tick: number) {
        const y = this.y(tick)
        if (y < 40 || y > this.height - 30) this.scrollTo(tick)
        else this.invalidate()
    }

    hit(x: number, y: number, touch: boolean): Obj | undefined {
        const { editor } = this
        const rx = Math.max(this.unit * 0.62, touch ? Math.min(20, this.laneWidth * 0.6) : 8)
        const ry = Math.max(this.unit * 0.55, touch ? 16 : 8)
        let best: Obj | undefined
        let distance = Infinity
        for (const o of this.rowsBetween(this.tickAt(y + 60), this.tickAt(y - 60))) {
            if (!editor.editable(o)) continue
            const oy = this.y(o.tick) - (isTiming(o) ? 9 : 0)
            const spots = o.kind === 'note' && o.step === 'skip' ? [o.lane, this.outlineLane(o)] : [o.lane]
            for (const lane of spots) {
                let dx = Math.abs(this.x(lane) - x)
                if (isTiming(o)) {
                    const c = this.chip(o)
                    dx = x < c.x ? c.x - x : x > c.x + c.w ? x - c.x - c.w : 0
                }
                const dy = Math.abs(oy - y)
                if (dx > rx || dy > ry) continue
                // Prefer what is selected and what is drawn on top
                const d = Math.hypot(dx / rx, dy / ry) - (editor.sel.has(o.id) ? 0.1 : 0) + (o.kind === 'note' ? 0 : 0.02)
                if (d < distance) [best, distance] = [o, d]
            }
        }
        return best
    }
    inBox(b: Box) {
        const [l, r] = [Math.min(b.x0, b.x1), Math.max(b.x0, b.x1)]
        const [t0, t1] = [Math.min(b.tick0, b.tick1), Math.max(b.tick0, b.tick1)]
        return this.rowsBetween(t0, t1)
            .filter((o) => isGrouped(o) && this.editor.editable(o) && this.x(o.lane) >= l && this.x(o.lane) <= r)
            .map((o) => o.id)
    }
    rowsBetween(from: number, to: number) {
        this.index()
        let lo = 0
        let hi = this.rows.length
        while (lo < hi) {
            const mid = (lo + hi) >> 1
            if (this.rows[mid].tick < from) lo = mid + 1
            else hi = mid
        }
        const out: Obj[] = []
        for (let i = lo; i < this.rows.length && this.rows[i].tick <= to; i++) out.push(this.rows[i])
        return out
    }

    /** Precomputes what depends on neighbours, once per score. */
    private index() {
        const { score } = this.editor
        if (score === this.score) return
        this.score = score
        this.outlines.clear()
        this.chains = [...score.holds.values()].map((h) => holdInTime(score, h))
        this.rows = [...score.objs.values()].sort(byTickLane)
        this.pairs = simlines(this.rows.filter((o): o is Note => o.kind === 'note'))
        this.eased.clear()
        const running = new Map<string, boolean>()
        for (const o of this.rows) {
            if (o.kind !== 'speed' && o.kind !== 'hider') continue
            const key = [o.kind, o.layer, o.sub, o.kind === 'speed' ? o.add : `${o.connector}${o.mult}`].join()
            const from = running.get(key)
            this.eased.set(o.id, from ? (o.ease ? '_mid' : '_end') : o.ease ? '_start' : '')
            running.set(key, o.ease)
        }
        const spots = new Map<string, (typeof this.glows)[number]>()
        for (const o of this.rows) {
            if (!isGrouped(o) || (o.kind === 'note' && o.step === 'hidden')) continue
            const lane = o.kind === 'note' ? this.outlineLane(o) : o.lane
            const key = `${o.tick}/${lane.toFixed(2)}`
            const spot = spots.get(key)
            if (spot) spot.objs.push(o)
            else spots.set(key, { tick: o.tick, lane, objs: [o] })
        }
        this.glows = [...spots.values()].filter(({ objs }) => objs.length > 1 || objs.some((o) => o.kind === 'speed' && o.add && !o.sub))
    }

    // ---- drawing --------------------------------------------------------

    invalidate() {
        if (this.queued) return
        this.queued = true
        requestAnimationFrame(() => this.flush())
    }
    /** Draws now what would be drawn in the next frame. */
    flush() {
        if (!this.queued) return
        this.queued = false
        this.draw()
    }

    draw() {
        this.index()
        const { ctx, editor } = this
        // A phone may take the canvas away for a while, and hands it back without its scale
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
        ctx.globalAlpha = 1
        this.drawBase()
        if (settings.waveform && this.loudness) this.drawWaveform()
        this.drawGrid()
        const visible = this.drawNotes()
        for (const o of visible) if (isTiming(o)) this.drawTiming(o)
        for (const p of this.others) for (const o of visible) if (p.sel.has(o.id)) this.drawSelected(o, p.color)
        for (const o of visible) if ((this.preview ?? editor.sel).has(o.id)) this.drawSelected(o)
        this.drawGhost()
        for (const p of this.others) this.drawOther(p)
        this.drawCursor()
        this.drawBounds()
        if (this.box) this.drawBox(this.box)
        this.drawScrollMark()
        if (this.map) this.drawMap(this.map.end)
    }
    /** A picture of everything between two ticks, as MMW4A makes one of what is copied. */
    snapshot(width: number, height: number, from: number, to: number) {
        this.canvas.width = width
        this.canvas.height = height
        Object.assign(this, { dpr: 1, width, height })
        const [lo, hi] = [this.timing.toSec(from), this.timing.toSec(to)]
        this.zoom = Math.min(2, (height - SNAPSHOT_PAD * 2) / Math.max(0.001, hi - lo) / PX_PER_SEC)
        // In the middle, if it does not fill the height
        this.wanted = this.timing.toTick((lo + hi) / 2 - (this.anchorY - height / 2) / this.pxPerSec)
        this.index()
        this.drawBase()
        this.drawGrid()
        this.drawNotes()
        return new Promise<Blob | undefined>((done) => this.canvas.toBlob((b) => done(b ?? undefined), 'image/webp', 0.8))
    }

    /** Holds, notes and modifiers. Gives all that is on screen. */
    private drawNotes() {
        const { ctx, height, editor } = this
        const from = this.tickAt(height + 80)
        const to = this.tickAt(-80)
        const visible = this.rowsBetween(from, to)
        const front = (o: Obj) => !isGrouped(o) || editor.showAll || o.layer === editor.layer
        const shown = (o: Obj) => !isGrouped(o) || !editor.score.layers[o.layer]?.hidden || o.layer === editor.layer

        for (const chain of this.chains) {
            if (chain[chain.length - 1].tick < from || chain[0].tick > to || !shown(chain[0])) continue
            this.drawHold(chain, front(chain[0]) || front(chain[chain.length - 1]) ? 1 : 0.35)
        }
        // One for each spot, above the holds but below every note
        if (settings.overlapGlow)
            for (const { tick, lane, objs } of this.glows) {
                if (tick < from || tick > to || !objs.some(shown)) continue
                ctx.globalAlpha = objs.some(front) ? 1 : 0.35
                this.put('note_overlap_warn', this.x(lane), this.y(tick), this.unit * 3.5)
            }
        ctx.globalAlpha = 1
        if (settings.simlines) this.drawSimlines(from, to, shown, front)
        for (const pass of [false, true])
            for (const o of visible) if (!isTiming(o) && front(o) === pass && shown(o)) this.drawObj(o, pass ? 1 : 0.35)
        ctx.globalAlpha = 1
        return visible
    }

    private drawBase() {
        const { ctx, base, canvas, width, height, dpr } = this
        const picture = settings.background ? image(this.backgroundUrl ?? 'textures/default.png') : undefined
        const now = [
            canvas.width, canvas.height, dpr, width, height, this.left, this.right, this.editor.maxLane, picture,
            settings.sublanes, settings.colors, settings.laneOpacity, settings.backgroundBrightness,
        ]
        if (now.some((v, i) => v !== this.baseOf[i])) {
            this.baseOf = now
            base.width = canvas.width
            base.height = canvas.height
            const c = base.getContext('2d', { alpha: false })!
            c.setTransform(dpr, 0, 0, dpr, 0, 0)
            c.fillStyle = '#0d1016'
            c.fillRect(0, 0, width, height)
            this.drawBackground(c)
            this.drawLanes(c)
        }
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        ctx.drawImage(base, 0, 0)
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    private drawBackground(ctx: CanvasRenderingContext2D) {
        if (!settings.background) return
        const { width, height } = this
        const i = image(this.backgroundUrl ?? 'textures/default.png')
        if (!i) return
        const s = Math.max(width / i.naturalWidth, height / i.naturalHeight)
        const [w, h] = [i.naturalWidth * s, i.naturalHeight * s]
        ctx.drawImage(i, (width - w) / 2, (height - h) / 2, w, h)
        ctx.fillStyle = `rgba(0,0,0,${1 - settings.backgroundBrightness})`
        ctx.fillRect(0, 0, width, height)
    }

    private drawLanes(ctx: CanvasRenderingContext2D) {
        const { height } = this
        const c = settings.colors
        const max = this.editor.maxLane
        ctx.globalAlpha = settings.laneOpacity
        const step = settings.sublanes ? 0.5 : 1
        for (let lane = -max; lane <= max; lane += step) {
            // Main lanes are -3, -1, 1 and 3
            const whole = Number.isInteger(lane)
            const side = Math.abs(lane) > 4
            ctx.fillStyle = side
                ? (settings.sublanes ? whole : lane % 2 === 0) ? c.side1 : c.side2
                : !whole ? c.sublane
                : lane % 2 !== 0 ? c.mainLane : c.lane
            const x = this.x(lane) - this.column / 2
            ctx.fillRect(Math.floor(x), 0, Math.ceil(this.column) + 1, height)
        }
        ctx.globalAlpha = 1
        ctx.fillStyle = '#0d1016b0'
        ctx.fillRect(0, 0, this.left, height)
        ctx.fillRect(this.right, 0, this.width - this.right, height)
    }

    private drawWaveform() {
        const { ctx, height } = this
        const { left, right, perSec } = this.loudness!
        const offset = this.editor.score.musicOffset / 1000
        const { center, pxPerSec } = this
        const full = this.laneWidth * WAVE_LANES
        ctx.globalAlpha = settings.waveformOpacity
        ctx.fillStyle = settings.colors.waveform
        const top = this.scrollSec + this.anchorY / pxPerSec - offset
        const at = (y: number) => Math.floor((top - y / pxPerSec) * perSec)
        let i0 = at(height)
        for (let y = height - 1; y >= 0; y--) {
            const i1 = at(y)
            const from = Math.max(0, Math.min(i0 + 1, i1))
            const to = Math.min(i1, left.length - 1)
            i0 = i1
            if (to < from) continue
            let [l, r] = [0, 0]
            for (let i = from; i <= to; i++) {
                l += left[i]
                r += right[i]
            }
            // Silence still leaves a thin line, so one can see where the song begins
            const [wl, wr] = [l, r].map((sum) => Math.max(0.5, (full * sum) / (to - from + 1)))
            ctx.fillRect(center - wl, y, wl + wr, 1)
        }
        ctx.globalAlpha = 1
    }

    private drawGrid() {
        const { ctx, height } = this
        const { timing } = this.editor
        const c = settings.colors
        const top = this.tickAt(0)
        let measure = Math.max(0, timing.measureAt(Math.max(0, this.tickAt(height))))
        const step = gridStep(settings.division)
        ctx.lineWidth = 1
        ctx.font = `600 ${Math.min(17, Math.max(12, this.unit * 0.5))}px ${FONT}`
        ctx.textBaseline = 'bottom'
        for (; ; measure++) {
            const start = timing.measureToTick(measure)
            if (start > top) break
            const end = timing.measureToTick(measure + 1)
            const beat = (4 / timing.sigAt(start).den) * 480
            const pxPerTick = (this.y(start) - this.y(end)) / (end - start)
            if (step * pxPerTick > 4) {
                // As in MMW4A, the finer the fraction of the beat, the shorter and fainter its line
                const fractions = new Map<number, number[]>()
                for (let t = start + step; t < end - 1; t += step) {
                    const n = fraction(((t - start) % beat) / beat)
                    if (n > 1) fractions.set(n, [...(fractions.get(n) ?? []), t])
                }
                ctx.strokeStyle = c.divider
                for (const [n, ticks] of fractions) {
                    const size = 1 / Math.sqrt(n)
                    ctx.globalAlpha = 1.2 * size
                    ctx.beginPath()
                    for (const t of ticks) this.line(t, 0)
                    ctx.stroke()
                    ctx.globalAlpha = Math.min(1, 1.2 * size + 0.3)
                    ctx.beginPath()
                    for (const t of ticks) this.rule(t, size)
                    ctx.stroke()
                }
            }
            ctx.strokeStyle = c.beat
            ctx.globalAlpha = 0.6
            ctx.beginPath()
            if (beat * pxPerTick > 4) for (let t = start + beat; t < end - 1; t += beat) this.line(t)
            ctx.stroke()
            ctx.globalAlpha = 1
            ctx.lineWidth = 2
            ctx.beginPath()
            this.line(start)
            ctx.stroke()
            ctx.lineWidth = 1
            const y = this.y(start) - 2
            ctx.fillStyle = '#000a'
            ctx.fillText(String(measure), this.left + 4, y + 1)
            ctx.fillStyle = '#ffffffd0'
            ctx.fillText(String(measure), this.left + 3, y)
        }
        // Nothing can be placed before the chart starts
        const zero = this.y(0)
        if (zero < height) {
            ctx.fillStyle = '#000a'
            ctx.fillRect(this.left, zero + 1, this.right - this.left, height - zero)
        }
    }
    /** A line across the lanes that goes on into the gutters, all the way unless told otherwise. */
    private line(tick: number, reach = 1) {
        const y = Math.round(this.y(tick)) + 0.5
        this.ctx.moveTo(this.left * (1 - reach), y)
        this.ctx.lineTo(this.right + (this.width - this.right) * reach, y)
    }
    /** Only the parts of a line in the gutters. */
    private rule(tick: number, reach: number) {
        const y = Math.round(this.y(tick)) + 0.5
        const { ctx, left, right } = this
        ctx.moveTo(Math.round(left * (1 - reach)), y)
        ctx.lineTo(left, y)
        ctx.moveTo(right, y)
        ctx.lineTo(right + Math.round((this.width - right) * reach), y)
    }

    private drawHold(chain: Note[], alpha: number) {
        const { ctx } = this
        const half = this.unit * 0.5
        let sound = 1
        let a = chain[0]
        // The outline runs between solid pieces; each stretch up to the next tick has its own sound
        for (let i = 1; i < chain.length; i++) {
            const b = chain[i]
            if (b.step === 'skip') continue
            for (let j = sound; j <= i; j++) {
                const [y0, y1] = [this.y(j === sound ? a.tick : chain[j - 1].tick), this.y(chain[j].tick)]
                const [ya, yb] = [this.y(a.tick), this.y(b.tick)]
                // Straight on the screen and in the game, also across a change of tempo
                const at = (y: number) => this.x(b.tick === a.tick ? b.lane : a.lane + ((b.lane - a.lane) * (y - ya)) / (yb - ya))
                const [x0, x1] = [at(y0), at(y1)]
                ctx.globalAlpha = alpha
                ctx.fillStyle = CONNECTOR[chain[j].connSfx]
                ctx.beginPath()
                ctx.moveTo(x0 - half, y0)
                ctx.lineTo(x0 + half, y0)
                ctx.lineTo(x1 + half, y1)
                ctx.lineTo(x1 - half, y1)
                ctx.fill()
            }
            sound = i + 1
            a = b
        }
        ctx.globalAlpha = 1
    }

    private drawSimlines(from: number, to: number, shown: (o: Obj) => boolean, front: (o: Obj) => boolean) {
        const { ctx } = this
        ctx.lineWidth = Math.max(1.5, this.unit * 0.07)
        ctx.strokeStyle = '#ffffff'
        for (const [l, r] of this.pairs) {
            if (l.tick < from || l.tick > to || !shown(l)) continue
            ctx.globalAlpha = front(l) ? 0.55 : 0.15
            const y = this.y(l.tick)
            ctx.beginPath()
            ctx.moveTo(this.x(this.outlineLane(l)), y)
            ctx.lineTo(this.x(this.outlineLane(r)), y)
            ctx.stroke()
        }
        ctx.globalAlpha = 1
    }

    private put(name: string, x: number, y: number, w: number, h = w) {
        const i = sprite(name)
        if (i) this.ctx.drawImage(fitted(i, w * this.dpr), x - w / 2, y - h / 2, w, h)
    }

    /** Placements follow drawNote and friends in MMW4A's ScoreEditorTimeline.cpp. */
    private drawObj(o: GroupedObj, alpha: number) {
        const { ctx } = this
        const u = this.unit
        const y = this.y(o.tick)
        const size = u * 1.75
        ctx.globalAlpha = alpha
        let x = this.x(o.lane)

        if (o.kind === 'note') {
            if (o.step === 'skip') {
                if (settings.stepOutlines) this.put('timeline_hold_step_skipped', x, y, size)
                x = this.x(this.outlineLane(o))
            }
            if (settings.hitboxes && this.editor.sel.has(o.id) && o.step !== 'hidden') this.drawHitbox(o, x)
            this.put(noteSprite(o), x, y, size)
            if (o.sfx) this.put(['', 'SFX_Mute', 'SFX_Alt2', 'SFX_Alt3', 'SFX_Alt4'][o.sfx], x + u * 0.42, y - u * 0.4, u * 0.55)
            const sim = simlineIcon(o)
            if (sim) this.put(sim, x - u * 0.42, y + u * 0.38, u * 0.65)
            if (o.shorten) this.put(['', 'early_perfect', 'early_great', 'early_good'][o.shorten], x, y, u, u * 1.5)
        } else {
            const cx = x + ((o.width - 1) * this.column) / 2
            this.put(this.modifierSprite(o), cx, y, size)
            const value = o.kind === 'speed' ? o.speed : o.kind === 'skip' ? o.skip : o.opacity
            this.drawValue(value, o.kind === 'hider', cx, y, u)
            const badge =
                o.kind === 'speed' && o.add ? 'timeline_speed_addition'
                : o.kind === 'skip' && o.late ? 'timeline_timeskip_late'
                : o.kind === 'hider' && o.mult ? 'timeline_opacity_multiplication'
                : ''
            if (badge) this.put(badge, cx + u * 0.56, y + u * 0.12, u * 0.36)
        }
        if (o.marker)
            this.put(['', 'timeline_mistake_comment', 'timeline_question_comment', 'timeline_info_comment'][o.marker], x - u * 0.46, y - u * 0.4, u * 0.42)
        if (o.sub) this.put('note_grouped_marker', x + u * 0.5, y + u * 0.5, u / 3, u / 2.5)
        ctx.globalAlpha = 1
    }

    private modifierSprite(o: SpeedChange | TimeSkip | Hider) {
        if (o.kind === 'skip') return `skip_${o.skip >= 0 ? 'pos' : 'neg'}_${o.product ? 'curr' : '1x'}`
        const ease = this.eased.get(o.id) ?? (o.ease ? '_start' : '')
        if (o.kind === 'speed') return `speed_change_${o.speed >= 0 ? 'positive' : 'negative'}${ease && '_ease' + ease}`
        return `hider_${o.connector ? 'connector' : 'note'}${ease}${o.opacity < 0 ? '_neg' : ''}`
    }

    private measure(text: string, font: string) {
        const key = font + text
        let w = this.widths.get(key)
        if (w === undefined) {
            // Zooming goes through many sizes
            if (this.widths.size > 2000) this.widths.clear()
            this.ctx.font = font
            this.widths.set(key, (w = this.ctx.measureText(text).width))
        }
        return w
    }
    private drawValue(v: number, whole: boolean, x: number, y: number, u: number) {
        const { ctx } = this
        const [int, frac] = whole ? [String(Math.abs(v)), ''] : Math.abs(v).toFixed(2).split('.')
        ctx.fillStyle = v < 0 ? '#000' : '#fff'
        ctx.textBaseline = 'middle'
        const big = `700 ${u * (whole ? 0.36 : 0.44)}px ${FONT}`
        const small = `700 ${u * 0.27}px ${FONT}`
        const w1 = this.measure(int, big)
        const w2 = frac ? this.measure(frac, small) + 1 : 0
        const left = x - (w1 + w2) / 2
        ctx.textAlign = 'left'
        if (frac) {
            ctx.font = small
            ctx.fillText(frac, left + w1 + 1, y - u * 0.05)
        }
        ctx.font = big
        ctx.fillText(int, left, y + u * 0.03)
    }

    /**
     * Judgment windows at true scale: ±50, 83, 117 and 167 ms, in MMW4A's colors. Every
     * note can be hit as late as Bad. Only the early side differs: ticks start at Good
     * there, and any note may be cut shorter.
     */
    private drawHitbox(o: Note, x: number) {
        const { ctx, timing } = this
        const t = timing.toSec(o.tick)
        const plainTick = (o.role === 'mid' || o.role === 'end') && o.flick === 'none'
        const early = o.shorten || (plainTick ? 3 : 4)
        const width = this.laneWidth * 1.8
        const windows = [0, 3, 5, 7, 10].map((f) => f / 60)
        const colors = ['#ffffff80', '#ff007180', '#ff9b0080', '#00771580']
        const band = (from: number, to: number) => {
            const [a, b] = [this.y(timing.toTick(t + to)), this.y(timing.toTick(t + from))]
            ctx.fillRect(x - width / 2, a, width, b - a)
        }
        colors.forEach((color, i) => {
            ctx.fillStyle = color
            band(windows[i], windows[i + 1])
            if (i < early) band(-windows[i + 1], -windows[i])
        })
    }

    private chip(o: Obj) {
        const { ctx } = this
        const text = o.kind === 'wp' ? o.name || '—' : o.kind === 'sig' ? `${o.num}/${o.den}` : o.kind === 'bpm' ? String(+o.bpm.toFixed(3)) : ''
        // The two rightmost lanes sit side by side, so their chips must fit a lane
        const tight = o.kind !== 'wp' && this.laneWidth < 44
        const font = (ctx.font = `600 ${tight ? 10 : 12}px ${FONT}`)
        const w = Math.min(this.right - this.left - 4, Math.max(tight ? this.laneWidth - 2 : 0, this.measure(text, font) + (tight ? 6 : 12)))
        const x = o.kind === 'wp' ? this.x(o.lane) - Math.min(w / 2, this.column / 2) : this.x(o.lane) - w / 2
        return { text, w, x: Math.min(this.right - w - 1, Math.max(this.left + 1, x)) }
    }
    private drawTiming(o: Obj) {
        const { ctx } = this
        const y = this.y(o.tick)
        const c = this.chip(o)
        const color = TIMING_COLOR[o.kind as 'wp']
        ctx.strokeStyle = color
        ctx.globalAlpha = 0.6
        ctx.lineWidth = 1.5
        ctx.beginPath()
        ctx.moveTo(this.left, y)
        ctx.lineTo(this.right, y)
        ctx.stroke()
        ctx.globalAlpha = 1
        ctx.fillStyle = '#10141bd9'
        round(ctx, c.x, y - 18, c.w, 17, 4)
        ctx.fill()
        ctx.stroke()
        ctx.fillStyle = color
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        ctx.textAlign = 'center'
        ctx.fillText(c.text, c.x + c.w / 2, y - 9, c.w - 5)
        ctx.textAlign = 'left'
    }

    private drawSelected(o: Obj, color = '#ffe14d') {
        const { ctx } = this
        ctx.strokeStyle = color
        ctx.fillStyle = color + '22'
        ctx.lineWidth = 2
        if (isTiming(o)) {
            const c = this.chip(o)
            round(ctx, c.x - 2, this.y(o.tick) - 20, c.w + 4, 21, 5)
        } else {
            const u = this.unit
            const w = u * 1.3 + (o.kind !== 'note' ? (o.width - 1) * this.column : 0)
            round(ctx, this.x(o.lane) - u * 0.65, this.y(o.tick) - u * 0.65, w, u * 1.3, 6)
        }
        ctx.fill()
        ctx.stroke()
    }

    private drawGhost() {
        const { editor } = this
        const g = this.ghost
        if (!g) {
            if (this.hover && editor.activeTool !== 'select' && !this.playing) this.drawTarget(this.hover.tick, this.hover.lane, 0.5)
            return
        }
        if (g.tick !== undefined) this.drawTarget(g.tick, g.lane ?? 0, 1)
        for (const [a, b] of g.holds) this.drawHold([a, b], 0.7)
        for (const o of g.objs)
            if (isGrouped(o)) {
                const [step] = o.kind === 'note' && o.step === 'skip' ? [{ ...o, hold: -1 }] : [o]
                this.drawObj(step, 0.75)
            } else this.drawTiming(o)
    }
    /** Row and column under the finger, long enough to be seen around it. */
    private drawTarget(tick: number, lane: number, alpha: number) {
        const { ctx } = this
        ctx.globalAlpha = 0.14 * alpha
        ctx.fillStyle = '#fff'
        ctx.fillRect(this.x(lane) - this.column / 2, 0, this.column, this.height)
        ctx.globalAlpha = 0.9 * alpha
        ctx.strokeStyle = '#8fd0ff'
        ctx.lineWidth = 1.5
        ctx.beginPath()
        ctx.moveTo(0, this.y(tick))
        ctx.lineTo(this.width, this.y(tick))
        ctx.stroke()
        ctx.globalAlpha = 1
    }

    /** Where someone else is, with their name on the line. */
    private drawOther(p: (typeof this.others)[number]) {
        const { ctx, left, right } = this
        const y = this.y(p.tick)
        if (y < -20 || y > this.height + 20) return
        ctx.strokeStyle = ctx.fillStyle = p.color
        ctx.lineWidth = 2
        ctx.setLineDash([6, 5])
        ctx.beginPath()
        ctx.moveTo(left, y)
        ctx.lineTo(right, y)
        ctx.stroke()
        ctx.setLineDash([])
        ctx.font = `700 11px ${FONT}`
        const name = this.fit(p.name, 110)
        const w = ctx.measureText(name).width + 10
        // Right side: waypoints have their names on the left
        const at = right - w
        round(ctx, at, y - 16, w, 16, 4)
        ctx.fill()
        ctx.fillStyle = '#10141b'
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        ctx.fillText(name, at + 5, y - 7.5)
    }

    get handleY() {
        return Math.min(this.height - 11, Math.max(11, this.y(this.editor.cursor)))
    }
    private drawCursor() {
        const { ctx, left, right } = this
        const y = this.y(this.editor.cursor)
        ctx.strokeStyle = '#ff5d5d'
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.moveTo(left, y)
        ctx.lineTo(right, y)
        ctx.stroke()
        // The marker stays on screen, so the cursor can always be grabbed. Out of sight, it points the way
        const h = this.handleY
        const way = Math.sign(Math.round(y - h))
        const w = Math.min(18, this.gutter - 4)
        // From the lanes outwards
        const [edge, out] = settings.gutters === 'left' ? [left, -1] : [right, 1]
        ctx.fillStyle = '#ff5d5d'
        ctx.globalAlpha = way ? 0.75 : 1
        ctx.beginPath()
        if (way) {
            ctx.moveTo(edge + (w + 2) * out, h - 7 * way)
            ctx.lineTo(edge + 2 * out, h - 7 * way)
            ctx.lineTo(edge + (w / 2 + 2) * out, h + 8 * way)
        } else {
            ctx.moveTo(edge + w * out, h - 9)
            ctx.lineTo(edge, h)
            ctx.lineTo(edge + w * out, h + 9)
        }
        ctx.fill()
        ctx.globalAlpha = 1
    }
    /** While a gutter is held, a mark shows which part of the chart is in view. */
    private drawScrollMark() {
        if (!this.scrolling) return
        const { ctx, width, height, gutter } = this
        const shown = height / this.pxPerSec
        const from = this.lowestSec
        const range = Math.max(0.001, this.endSec - from)
        const size = Math.max(28, (height * shown) / (range + shown))
        const y = (height - size) * (1 - Math.min(1, (this.scrollSec - from) / range))
        ctx.fillStyle = '#4a94ff'
        const w = Math.min(24, gutter - 6)
        const at = [...(this.left ? [3] : []), ...(this.right < width ? [width - w - 3] : [])]
        for (const x of at) {
            round(ctx, x, y + 2, w, size - 4, 4)
            ctx.fill()
        }
    }

    /** The whole chart at a glance: how busy it is, its waypoints and the part in view. */
    private drawMap(end: number) {
        const { ctx, width, height, editor } = this
        const { timing } = editor
        const pad = MAP_PAD
        const y = (tick: number) => this.mapY(tick, end)
        ctx.fillStyle = '#0a0d14d2'
        ctx.fillRect(0, 0, width, height)

        // Notes per strip of the chart
        const { x: x0, width: track } = this.mapBar
        const strip = 4
        const busy = new Array<number>(Math.ceil(height / strip)).fill(0)
        const points: Extract<Obj, { kind: 'wp' }>[] = []
        for (const o of this.rows) {
            if (o.kind === 'wp' && o.tick <= end) points.push(o)
            else if (o.kind === 'note') busy[Math.floor(y(o.tick) / strip)]++
        }
        const most = Math.max(1, ...busy)
        ctx.fillStyle = '#ffffff14'
        round(ctx, x0, pad - 6, track, height - pad * 2 + 12, 6)
        ctx.fill()
        ctx.fillStyle = '#7fb2ff'
        busy.forEach((n, i) => {
            const w = (n / most) * (track - 8)
            if (n) ctx.fillRect(x0 + (track - w) / 2, i * strip, w, strip - 1)
        })

        // The part in view
        const [top, bottom] = [y(this.tickAt(0)), y(this.tickAt(height))]
        const h = Math.max(10, bottom - top)
        const at = Math.min(height - pad + 4 - h, Math.max(pad - 4, (top + bottom - h) / 2))
        round(ctx, x0 - 4, at, track + 8, h, 5)
        ctx.fillStyle = '#ffffff30'
        ctx.fill()
        ctx.strokeStyle = '#fff'
        ctx.lineWidth = 2
        ctx.stroke()

        // Where the others are
        for (const p of this.others) {
            const at = y(p.tick)
            ctx.fillStyle = p.color
            round(ctx, x0 - 6, at - 2, track + 12, 4, 2)
            ctx.fill()
            ctx.beginPath()
            ctx.arc(x0 + track + 8, at, 5, 0, 7)
            ctx.fill()
        }

        // The waypoint whose section is in view stands out
        const current = points.reduce<Obj | undefined>((a, o) => (o.tick <= this.scroll + 1 ? o : a), undefined)
        const row = Math.min(24, Math.max(15, (height - pad) / Math.max(1, points.length)))
        const x = x0 + track + 26
        const seconds = Math.max(0, timing.toSec(this.place))
        const place = `${Math.floor(timing.measureAt(this.place))}`
        const time = `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
        ctx.textBaseline = 'middle'
        ctx.textAlign = 'right'
        ctx.fillStyle = '#fff'
        ctx.font = `700 26px ${FONT}`
        ctx.fillText(time, width - 14, height / 2 - 12)
        ctx.fillStyle = '#ffffffb0'
        ctx.font = `600 15px ${FONT}`
        ctx.fillText(place, width - 14, height / 2 + 14)
        ctx.textAlign = 'left'
        const spots = spread(points.map((o) => y(o.tick)), row, row / 2 + 1, height - row / 2 - 1, points.indexOf(current as (typeof points)[0]))
        this.mapNames = []
        points.forEach((o, i) => {
            const lit = o === current
            const from = y(o.tick)
            ctx.strokeStyle = ctx.fillStyle = TIMING_COLOR.wp
            ctx.globalAlpha = lit ? 1 : 0.75
            ctx.lineWidth = lit ? 2.5 : 1.5
            ctx.beginPath()
            ctx.moveTo(x0, from)
            ctx.lineTo(x0 + track + 6, from)
            const to = spots[i]
            if (to !== undefined) ctx.lineTo(x - 6, to)
            ctx.stroke()
            if (to === undefined) return
            ctx.font = `${lit ? 700 : 600} ${Math.min(15, row - 3)}px ${FONT}`
            const name = this.fit(o.name || '—', width - x - 90)
            this.mapNames.push({ tick: o.tick, y: to, right: x + ctx.measureText(name).width + 12 })
            if (lit) {
                round(ctx, x - 6, to - row / 2 + 1, ctx.measureText(name).width + 14, row - 2, 5)
                ctx.fill()
                ctx.fillStyle = '#10141b'
            }
            ctx.fillText(name, x + 1, to + 0.5)
        })
        ctx.globalAlpha = 1
    }
    private fit(text: string, room: number) {
        const { ctx } = this
        if (ctx.measureText(text).width <= room) return text
        let chars = [...text]
        while (chars.length > 1 && ctx.measureText(chars.join('') + '…').width > room) chars = chars.slice(0, -1)
        return chars.join('') + '…'
    }

    /** Arrows at the edges for what is dragged or pasted out of sight, as in MMW4A's drawDragBoundIndicators. */
    private drawBounds() {
        const { editor, ctx } = this
        if (!this.moving && !editor.pasting) return
        const objs = (this.moving ? editor.selected : (this.ghost?.objs ?? [])).filter(isGrouped)
        const [w, h] = [this.unit * 1.1, this.unit * 1.3]
        const edge = (o: GroupedObj) => o.lane + (o.kind === 'note' ? 0 : (o.width - 1) * (settings.sublanes ? 0.5 : 1))
        for (const top of [true, false]) {
            const out = objs.filter((o) => (top ? this.y(o.tick) < 0 : this.y(o.tick) > this.height))
            const range = (list: GroupedObj[]) => [Math.min(...list.map((o) => o.lane)), Math.max(...list.map(edge))]
            const notes = range(out.filter((o) => o.kind === 'note'))
            const others = range(out.filter((o) => o.kind !== 'note'))
            // The outermost lanes only; modifiers just where they reach past the notes
            const marks = [
                ...(notes[0] <= notes[1] ? [...new Set(notes)].map((l) => [l, 'note'] as const) : []),
                ...(others[0] <= others[1] ? [...new Set([others[0] < notes[0] ? others[0] : NaN, others[1] > notes[1] ? others[1] : NaN])] : [])
                    .filter((l) => !Number.isNaN(l)).map((l) => [l, 'modifier'] as const),
            ]
            for (const [lane, kind] of marks) {
                const i = image(`textures/timeline/timeline_${kind}_drag_indicator.png`)
                if (!i) continue
                ctx.save()
                // Clear of the labels in the top corner
                ctx.translate(this.x(lane), top ? 32 + h / 2 : this.height - 6 - h / 2)
                if (!top) ctx.rotate(Math.PI)
                ctx.drawImage(i, -w / 2, -h / 2, w, h)
                ctx.restore()
            }
        }
    }

    private drawBox(b: Box) {
        const { ctx } = this
        const [y0, y1] = [this.y(b.tick0), this.y(b.tick1)]
        const color = { add: '#35d95a', remove: '#ff7d7d', toggle: '#ffc94d', 'toggle-families': '#ffc94d', families: '#8fd0ff', replace: '#8fd0ff' }[this.boxMode]
        ctx.fillStyle = color + '2e'
        ctx.strokeStyle = color
        ctx.lineWidth = 1.5
        ctx.fillRect(b.x0, y0, b.x1 - b.x0, y1 - y0)
        ctx.strokeRect(b.x0, y0, b.x1 - b.x0, y1 - y0)
    }
}

export const noteSprite = (n: Note) =>
    n.step === 'hidden' ? 'timeline_hold_step_hidden'
    : n.flick !== 'none' ? 'timeline_flick_' + n.flick
    : n.role === 'tap' ? 'timeline_tap'
    : n.role === 'start' ? 'timeline_hold_start'
    : 'timeline_hold_step_normal'

/** Which part of a beat a point is: 2 for halves, 3 for thirds, 1 for the beat itself. */
export const fraction = (v: number) => {
    for (let n = 1; n <= 48; n++) if (Math.abs(v * n - Math.round(v * n)) < 1e-6 * n) return n
    return 48
}

const round = (c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => {
    c.beginPath()
    c.roundRect(x, y, w, h, r)
}

/**
 * Moves labels apart that would overlap, given from the bottom of the screen up. When
 * there are more than fit, some get no place, but never the one to `keep`.
 */
export const spread = (at: number[], size: number, top: number, bottom: number, keep = -1): (number | undefined)[] => {
    const fits = Math.max(1, Math.floor((bottom - top) / size + 1e-6) + 1)
    let chosen = at.map((_, i) => i)
    if (at.length > fits) {
        const every = at.length / fits
        chosen = Array.from({ length: fits }, (_, i) => Math.floor(i * every))
        if (keep >= 0 && !chosen.includes(keep)) {
            const near = chosen.reduce((a, c, i) => (Math.abs(c - keep) < Math.abs(chosen[a] - keep) ? i : a), 0)
            chosen[near] = keep
        }
    }
    const out: (number | undefined)[] = at.map(() => undefined)
    let limit = bottom
    for (const i of chosen) limit = (out[i] = Math.min(at[i], limit)) - size
    limit = top
    for (const i of [...chosen].reverse()) limit = (out[i] = Math.max(out[i]!, limit)) + size
    return out
}
