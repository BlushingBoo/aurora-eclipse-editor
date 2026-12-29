import { BANDS, COLS_PER_SEC } from './spectrum'
import { lines, sectionAt, times, TimingDraft } from './draft'

const BUCKET = 128
const TILE = 400
export const RULER = 24
export const FLAGS = 24
export const GRIPS = 34
const HITS = 12
const FONT = '"Noto Sans", "Noto Sans JP", "Noto Sans KR", system-ui, sans-serif'

export type Grip =
    /** Start of a section. */
    | { kind: 'section'; index: number; time: number }
    | { kind: 'bar'; index: number; time: number; beat: number }
    | { kind: 'edge'; index: 0 | 1; time: number }
export interface Scene {
    draft: TimingDraft
    selected: number
    /** Timing tools, as opposed to cutting. */
    timing: boolean
    division: number
    range?: [number, number]
    time: number
    held?: Grip
}

/** Dark to bright: the editor's night blue, its accent blue, then warm for the loudest. */
const COLORS = (() => {
    const stops = [[0, 17, 19, 42], [0.3, 38, 44, 104], [0.6, 48, 112, 190], [0.83, 198, 140, 92], [1, 246, 208, 132]]
    const out = new Uint8ClampedArray(256 * 4)
    for (let i = 0; i < 256; i++) {
        const v = i / 255
        const k = Math.max(1, stops.findIndex((s) => s[0] >= v))
        const [a, b] = [stops[k - 1], stops[k]]
        const f = (v - a[0]) / (b[0] - a[0])
        for (let c = 1; c < 4; c++) out[i * 4 + c - 1] = a[c] + (b[c] - a[c]) * f
        out[i * 4 + 3] = 255
    }
    return out
})()

/** Draws the song: overview, ruler, waveform and spectrogram with the grid on top. */
export class SongView {
    width = 1
    height = 1
    /** Song time at the left edge. */
    start = 0
    scale = 80
    hits = new Float32Array()
    private ctx: CanvasRenderingContext2D
    private mini: HTMLCanvasElement
    private low: Float32Array
    private high: Float32Array
    private tiles: (HTMLCanvasElement | undefined)[] = []
    private pcm: Float32Array
    private rate: number

    constructor(readonly canvas: HTMLCanvasElement, readonly overview: HTMLCanvasElement, music: AudioBuffer) {
        this.ctx = canvas.getContext('2d')!
        this.mini = document.createElement('canvas')
        this.rate = music.sampleRate
        this.pcm = new Float32Array(music.length)
        for (let c = 0; c < music.numberOfChannels; c++) {
            const d = music.getChannelData(c)
            for (let i = 0; i < d.length; i++) this.pcm[i] += d[i] / music.numberOfChannels
        }
        const count = Math.ceil(this.pcm.length / BUCKET)
        this.low = new Float32Array(count)
        this.high = new Float32Array(count)
        for (let b = 0; b < count; b++) {
            let [lo, hi] = [0, 0]
            for (let i = b * BUCKET; i < Math.min(this.pcm.length, (b + 1) * BUCKET); i++) {
                if (this.pcm[i] < lo) lo = this.pcm[i]
                if (this.pcm[i] > hi) hi = this.pcm[i]
            }
            this.low[b] = lo
            this.high[b] = hi
        }
    }
    get samples() {
        return this.pcm.slice()
    }
    get length() {
        return this.pcm.length / this.rate
    }
    addBands(from: number, bands: Uint8Array) {
        const cols = bands.length / BANDS
        const c = document.createElement('canvas')
        c.width = cols
        c.height = BANDS
        const img = new ImageData(cols, BANDS)
        for (let x = 0; x < cols; x++)
            for (let b = 0; b < BANDS; b++) {
                const o = ((BANDS - 1 - b) * cols + x) * 4
                const v = bands[x * BANDS + b] * 4
                img.data.set(COLORS.subarray(v, v + 4), o)
            }
        c.getContext('2d')!.putImageData(img, 0, 0)
        this.tiles[from / TILE] = c
    }

    // ---- geometry -------------------------------------------------------

    resize() {
        const dpr = Math.min(3, devicePixelRatio || 1)
        this.width = Math.max(1, this.canvas.clientWidth)
        this.height = Math.max(1, this.canvas.clientHeight)
        this.canvas.width = this.width * dpr
        this.canvas.height = this.height * dpr
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        const w = (this.mini.width = this.overview.width = Math.max(1, this.overview.clientWidth * dpr))
        const hh = (this.mini.height = this.overview.height = Math.max(1, this.overview.clientHeight * dpr))
        const c = this.mini.getContext('2d')!
        c.fillStyle = '#6f7bc4'
        this.wave(c, 0, this.length / w, w, hh / 2, hh / 2 - 1)
    }
    x(t: number) {
        return (t - this.start) * this.scale
    }
    at(x: number) {
        return this.start + x / this.scale
    }
    /** Zooms around a point that stays under the finger. */
    zoom(scale: number, x = this.width / 2, t = this.at(x)) {
        this.scale = Math.min(3000, Math.max((this.width * 0.9) / (this.length + 1), scale))
        this.scroll(t - x / this.scale)
    }
    scroll(start: number) {
        const span = this.width / this.scale
        this.start = Math.min(Math.max(-span * 0.1, this.length - span * 0.9), Math.max(-span * 0.1, start))
    }
    get wavesTop() {
        return RULER + FLAGS
    }
    get gripsTop() {
        return this.wavesTop + Math.round((this.height - this.wavesTop - GRIPS - HITS) * 0.36)
    }

    /** Everything that can be dragged, the most specific last. */
    grips(s: Scene): Grip[] {
        if (!s.timing) return (s.range ?? []).map((time, index) => ({ kind: 'edge', index: index as 0 | 1, time }))
        const { draft } = s
        const at = times(draft)
        const out: Grip[] = []
        const [from, to] = [this.at(-20), this.at(this.width + 20)]
        const bars = lines(draft, from, to, 1, 'bar')
        const stride = this.stride(bars)
        for (const l of bars) {
            if (l.measure % stride || at.some((t) => Math.abs(t - l.time) < 1e-6)) continue
            out.push({ kind: 'bar', index: sectionAt(draft, l.time, at), time: l.time, beat: l.beat })
        }
        at.forEach((time, index) => time > from && time < to && out.push({ kind: 'section', index, time }))
        return out
    }
    /** Bars per grip, so that they stay far enough apart for a finger. */
    private stride(bars: { time: number }[]) {
        if (bars.length < 2) return 1
        const gap = ((bars[bars.length - 1].time - bars[0].time) / (bars.length - 1)) * this.scale
        let n = 1
        while (gap * n < 44) n *= 2
        return n
    }
    hit(s: Scene, x: number, y: number, touch: boolean): Grip | undefined {
        const reach = touch ? 22 : 10
        const inStrip = y > this.gripsTop - (touch ? 8 : 2) && y < this.gripsTop + GRIPS + (touch ? 8 : 2)
        let best: Grip | undefined
        let near = reach
        for (const g of this.grips(s)) {
            // Edges of the cut can be taken anywhere, the rest only by their handle
            if (g.kind !== 'edge' && !inStrip) continue
            const d = Math.abs(this.x(g.time) - x) - (g.kind === 'section' ? 4 : 0)
            if (d <= near) [best, near] = [g, d]
        }
        return best
    }
    flagAt(s: Scene, x: number, y: number) {
        if (!s.timing || y < RULER || y > RULER + FLAGS) return
        const at = times(s.draft)
        for (let i = at.length - 1; i >= 0; i--) {
            const left = this.flagX(at, i)
            if (x >= left - 4 && x <= left + this.flagWidth(s.draft.sections[i].bpm) + 4) return i
        }
    }
    private flagWidth(bpm: number) {
        this.ctx.font = `600 12px ${FONT}`
        return this.ctx.measureText(label(bpm)).width + 14
    }
    /** The flag of the section on screen stays in view while its start is further left. */
    private flagX(at: number[], i: number) {
        const x = this.x(at[i])
        const next = i + 1 < at.length ? this.x(at[i + 1]) : Infinity
        return x < 2 && next > 90 ? 2 : x
    }

    // ---- drawing --------------------------------------------------------

    private wave(c: CanvasRenderingContext2D, from: number, perPx: number, width: number, mid: number, half: number) {
        const { pcm, rate, low, high } = this
        const step = perPx * rate
        for (let x = 0; x < width; x++) {
            const a = (from + x * perPx) * rate
            if (a + step < 0 || a > pcm.length) continue
            let [lo, hi] = [0, 0]
            if (step > BUCKET * 2) {
                const to = Math.min(low.length, Math.ceil((a + step) / BUCKET))
                for (let b = Math.max(0, Math.floor(a / BUCKET)); b < to; b++) {
                    if (low[b] < lo) lo = low[b]
                    if (high[b] > hi) hi = high[b]
                }
            } else {
                const to = Math.min(pcm.length, Math.ceil(a + step) + 1)
                for (let i = Math.max(0, Math.floor(a)); i < to; i++) {
                    if (pcm[i] < lo) lo = pcm[i]
                    if (pcm[i] > hi) hi = pcm[i]
                }
            }
            c.fillRect(x, mid - hi * half, 1, Math.max(1, (hi - lo) * half))
        }
    }

    draw(s: Scene) {
        const { ctx, width, height } = this
        const [top, grips] = [this.wavesTop, this.gripsTop]
        const spectro = grips + GRIPS
        const bottom = height - HITS
        ctx.fillStyle = '#11132a'
        ctx.fillRect(0, 0, width, height)

        ctx.fillStyle = '#7d8ae0'
        this.wave(ctx, this.start, 1 / this.scale, width, (top + grips) / 2, (grips - top) / 2 - 3)
        const tileSec = TILE / COLS_PER_SEC
        ctx.imageSmoothingEnabled = true
        for (let i = Math.max(0, Math.floor(this.start / tileSec)); i <= this.at(width) / tileSec; i++) {
            const tile = this.tiles[i]
            if (!tile) continue
            // Columns stand for the sound around their time, half a column to each side
            const x0 = Math.floor(this.x(i * tileSec - 0.5 / COLS_PER_SEC))
            const x1 = Math.floor(this.x(i * tileSec + (tile.width - 0.5) / COLS_PER_SEC))
            ctx.drawImage(tile, x0, spectro, x1 - x0, bottom - spectro)
        }
        this.drawRuler()
        ctx.fillStyle = '#191c38'
        ctx.fillRect(0, grips, width, GRIPS)
        ctx.fillRect(0, bottom, width, HITS)

        const at = times(s.draft)
        this.drawGrid(s, at)
        ctx.fillStyle = '#c9b8ff'
        if (this.scale > 12)
            for (const t of this.hits) {
                const x = this.x(t)
                if (x >= 0 && x <= width) ctx.fillRect(x - 0.75, bottom + 2, 1.5, HITS - 4)
            }
        if (s.range) this.drawRange(s.range, s.timing)
        if (s.timing) this.drawFlags(s, at)
        this.drawGrips(s)

        const px = this.x(s.time)
        ctx.fillStyle = '#0a0b1caa'
        ctx.fillRect(px - 2, RULER, 4, height)
        ctx.fillStyle = '#ff5d5d'
        ctx.fillRect(px - 1, RULER - 6, 2, height)
        ctx.beginPath()
        ctx.moveTo(px - 6, RULER - 10)
        ctx.lineTo(px + 6, RULER - 10)
        ctx.lineTo(px, RULER)
        ctx.fill()
        this.drawOverview(s)
    }
    private drawRuler() {
        const { ctx, width } = this
        ctx.fillStyle = '#191c38'
        ctx.fillRect(0, 0, width, RULER + FLAGS)
        const step = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60].find((v) => v * this.scale > 58) ?? 60
        ctx.font = `500 11px ${FONT}`
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        for (let i = Math.max(0, Math.ceil(this.start / step - 1)); i * step <= Math.min(this.length, this.at(width)); i++) {
            const t = i * step
            const x = this.x(t)
            ctx.fillStyle = '#4b5284'
            ctx.fillRect(x, 4, 1, RULER - 8)
            ctx.fillStyle = '#a9b0da'
            ctx.fillText(clock(t, step < 0.1 ? 2 : step < 1 ? 1 : 0), x + 4, RULER / 2)
        }
    }
    private drawGrid(s: Scene, at: number[]) {
        const { ctx, width, height } = this
        const [from, to] = [this.start, this.at(width)]
        const span = to - from
        const bars = lines(s.draft, from - 0.01, to, 1, 'bar')
        const beatPx = (60 / s.draft.sections[sectionAt(s.draft, (from + to) / 2, at)].bpm) * this.scale
        const division = s.division > 1 && beatPx / s.division >= 9 ? s.division : 1
        const all = span < 400 && beatPx >= 7 ? lines(s.draft, from, to, division) : bars
        const stride = this.stride(bars)
        const top = this.wavesTop
        for (const l of all) {
            if (l.kind === 'bar' && l.measure % stride) continue
            const x = Math.round(this.x(l.time))
            ctx.fillStyle = l.kind === 'bar' ? '#0a0b1c99' : '#0a0b1c55'
            ctx.fillRect(x - 1, top, 3, height)
            ctx.fillStyle = l.kind === 'bar' ? '#fffffff0' : l.kind === 'beat' ? '#ffffff80' : '#ffffff30'
            ctx.fillRect(x, top, 1, height)
        }
        ctx.font = `600 11px ${FONT}`
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        for (const l of bars) {
            if (l.measure % stride) continue
            const x = this.x(l.time) + (s.timing ? 12 : 4)
            ctx.fillStyle = '#eceefb'
            ctx.fillText(String(l.measure), x, this.gripsTop + GRIPS / 2)
        }
    }
    private drawFlags(s: Scene, at: number[]) {
        const { ctx } = this
        ctx.font = `600 12px ${FONT}`
        ctx.textBaseline = 'middle'
        ctx.textAlign = 'left'
        at.forEach((_, i) => {
            const x = this.flagX(at, i)
            const text = label(s.draft.sections[i].bpm)
            const w = this.flagWidth(s.draft.sections[i].bpm)
            if (x + w < 0 || x > this.width) return
            const on = i === s.selected
            ctx.fillStyle = on ? '#ff9ec4' : '#4a2a48'
            ctx.beginPath()
            ctx.roundRect(x, RULER + 3, w, FLAGS - 6, 5)
            ctx.fill()
            ctx.fillStyle = on ? '#2d0c1c' : '#ffd3e4'
            ctx.fillText(text, x + 7, RULER + FLAGS / 2 + 0.5)
            const line = this.x(at[i])
            ctx.fillStyle = '#ff9ec4'
            ctx.fillRect(line - 1, RULER + FLAGS - 3, 2, this.height)
        })
    }
    private drawGrips(s: Scene) {
        const { ctx } = this
        const mid = this.gripsTop + GRIPS / 2
        for (const g of this.grips(s)) {
            if (g.kind === 'edge') continue
            const on = s.held && s.held.kind === g.kind && s.held.index === g.index && (g.kind !== 'bar' || (s.held as typeof g).beat === g.beat)
            const mine = g.index === s.selected
            const x = this.x(g.time)
            const [w, hh] = g.kind === 'section' ? [16, 26] : [10, 20]
            ctx.fillStyle = on ? '#ffe14d' : g.kind === 'section' ? (mine ? '#ff9ec4' : '#b8708f') : mine ? '#4a94ff' : '#55609f'
            ctx.beginPath()
            ctx.roundRect(x - w / 2, mid - hh / 2, w, hh, w / 2)
            ctx.fill()
            ctx.fillStyle = '#11132a'
            if (g.kind === 'section') for (const d of [-3, 2]) ctx.fillRect(x + d, mid - 6, 1.5, 12)
            else ctx.fillRect(x - 0.75, mid - 5, 1.5, 10)
        }
    }
    private drawRange([a, b]: [number, number], timing: boolean) {
        const { ctx, height, width } = this
        const [x0, x1] = [this.x(a), this.x(b)]
        const top = timing ? 0 : RULER
        if (timing) {
            ctx.fillStyle = '#ffe14d1f'
            ctx.fillRect(x0, 0, x1 - x0, height)
        } else {
            ctx.fillStyle = '#0a0b1cb8'
            ctx.fillRect(0, top, Math.max(0, x0), height)
            ctx.fillRect(x1, top, Math.max(0, width - x1), height)
        }
        ctx.fillStyle = '#ffe14d'
        for (const [x, way] of [[x0, 1], [x1, -1]]) {
            ctx.fillRect(x - 1, top, 2, height)
            if (timing) continue
            const y = this.gripsTop + GRIPS / 2
            ctx.beginPath()
            ctx.roundRect(Math.min(x, x + way * 18), y - 17, 18, 34, 5)
            ctx.fill()
            ctx.fillStyle = '#11132a'
            for (const d of [6, 11]) ctx.fillRect(x + way * d - 0.75, y - 7, 1.5, 14)
            ctx.fillStyle = '#ffe14d'
        }
    }
    private drawOverview(s: Scene) {
        const o = this.overview
        const c = o.getContext('2d')!
        const x = (t: number) => (t / this.length) * o.width
        c.fillStyle = '#11132a'
        c.fillRect(0, 0, o.width, o.height)
        c.drawImage(this.mini, 0, 0)
        if (s.range) {
            c.fillStyle = '#ffe14d45'
            c.fillRect(x(s.range[0]), 0, x(s.range[1]) - x(s.range[0]), o.height)
        }
        c.fillStyle = '#ff9ec4'
        if (s.timing) for (const t of times(s.draft)) c.fillRect(x(t) - 1, 0, 2, o.height)
        const [a, b] = [Math.max(1, x(this.start)), Math.min(o.width - 1, x(this.at(this.width)))]
        c.fillStyle = '#ffffff1c'
        c.fillRect(a, 0, b - a, o.height)
        c.strokeStyle = '#eceefb'
        c.lineWidth = 2
        c.strokeRect(a, 1, b - a, o.height - 2)
        c.fillStyle = '#ff5d5d'
        c.fillRect(x(s.time) - 1, 0, 3, o.height)
    }
}
const label = (bpm: number) => +bpm.toFixed(2) + ' BPM'
export const clock = (s: number, digits = 2) => {
    const sign = s < 0 ? '−' : ''
    s = Math.abs(s)
    const p = 10 ** digits
    s = Math.round(s * p) / p
    return `${sign}${Math.floor(s / 60)}:${(s % 60).toFixed(digits).padStart(digits ? digits + 3 : 2, '0')}`
}
export const parseClock = (s: string) => {
    const neg = /^\s*[-−]/.test(s)
    const v = s.replace(/^\s*[-−+]/, '').replace(',', '.').split(':').reduce((sum, x) => sum * 60 + parseFloat(x || '0'), 0)
    return Number.isFinite(v) ? (neg ? -v : v) : undefined
}
