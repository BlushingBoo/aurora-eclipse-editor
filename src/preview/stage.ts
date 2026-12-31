/**
 * What the ESM engine would show, computed from the same baked entities the
 * game reads. The time scale and approach math follows sonolus-esm-engine
 * (MIT, Copyright (c) 2026 NonSpicyBurrito); hit effects and sizes follow the
 * MMW4A preview.
 */
import { DataItem, Entity, item, num, ref } from '../model/entities'
import { Timing } from '../model/tempo'
import { ofKind, Score, TICKS_PER_BEAT } from '../model/types'
import { writeLevel } from '../model/write'
import { settings } from '../store/settings'
import { fitted, image, sprite } from '../timeline/sprites'

interface Segment {
    time: number
    scaled: number
    skip: number
    late: boolean
    scale: number
    ease: boolean
    nextTime: number
    nextScale: number
}
interface Fade {
    time: number
    opacity: number
    ease: boolean
    nextTime: number
    nextOpacity: number
}
interface Group {
    speed: number
    segments: Segment[]
    notes: Fade[]
    connectors: Fade[]
    /** What everything in the group shares at one moment. */
    now?: { time: number; scaled: number; notes: number; connectors: number }
}
export interface PvNote {
    id: number
    time: number
    lane: number
    group: Group
    /** Scaled time at which the note sits on the judgment line. */
    target: number
    hidden: boolean
    sprite: string
    kind: 'tap' | 'hold' | 'tick' | 'left' | 'right' | 'up' | 'down'
}
interface PvHold {
    chain: PvNote[]
    first: number
    last: number
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const remap = (a: number, b: number, c: number, d: number, x: number) => c + ((d - c) * (x - a)) / (b - a)
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))

const scaledIn = (t: number, s: Segment) => {
    if (t < s.time) return s.scaled + (t - s.time) * s.scale
    if (t === s.time) return s.scaled + (s.late ? 0 : s.skip)
    if (!s.ease) return s.scaled + s.skip + (t - s.time) * s.scale
    return s.scaled + s.skip + (t - s.time) * remap(s.time, s.nextTime, s.scale, s.nextScale, (s.time + t) / 2)
}
const segmentAt = <T extends { time: number }>(a: T[], t: number) => {
    let lo = 0
    let hi = a.length - 1
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (a[mid].time <= t) lo = mid
        else hi = mid - 1
    }
    return a[lo]
}
export const scaledTime = (g: Group, t: number) => (g.segments.length ? scaledIn(t, segmentAt(g.segments, t)) : t)
const targetTime = (g: Group, t: number) => {
    const first = g.segments[0]
    if (!first) return t
    return t < first.time ? t * first.scale : scaledTime(g, t)
}
const opacity = (a: Fade[], t: number) => {
    if (!a.length) return 1
    const s = segmentAt(a, t)
    if (t < s.time || !s.ease) return clamp(s.opacity, 0, 1)
    return clamp(remap(s.time, s.nextTime, s.opacity, s.nextOpacity, t), 0, 1)
}

const moment = (g: Group, time: number) =>
    g.now?.time === time ? g.now : (g.now = { time, scaled: scaledTime(g, time), notes: opacity(g.notes, time), connectors: opacity(g.connectors, time) })

/** Position and size along the lane, 0 at the hit. */
const approach = (t: number, a: number, b: number, c: number) => a * t ** 3 + b * t ** 2 + c * t + 1
const approachPos = (t: number) => approach(t, 0.6444, 1.6294, 1.8924)
const approachSize = (t: number) => approach(t, 0.601, 1.4536, 1.6396)
const LANE_ANGLE = (123.5 / 8 / 180) * Math.PI
const FAR = 0.8
/** How often a held note sends out a star of each color, and how long one flies, in seconds. */
const [SPRAY_EVERY, SPRAY_LIFE] = [0.065, 0.28]

/** A chart compiled for fast drawing at any time. */
export class Stage {
    readonly notes: PvNote[] = []
    readonly holds: PvHold[] = []
    readonly sims: [PvNote, PvNote][] = []
    readonly waypoints: { time: number; name: string }[]
    /** Times of everything that counts towards the combo, sorted. */
    readonly hits: PvNote[]

    constructor(score: Score, density = settings.density) {
        const timing = new Timing(score)
        const { entities } = writeLevel(score, density)
        const byName = new Map<string, Entity>()
        for (const e of entities) if (e.name) byName.set(e.name, e)
        const sec = (e: Entity) => timing.toSec(num(e, '#BEAT', 0) * TICKS_PER_BEAT)
        const chain = (head: string) => {
            const out: Entity[] = []
            for (let e = byName.get(head); e; e = byName.get(ref(e, 'next'))) out.push(e)
            return out
        }

        const groups = new Map<string, Group>()
        for (const e of entities) {
            if (e.archetype !== 'TimeScaleGroup') continue
            const fades = (head: string) =>
                chain(ref(e, head)).map((x, i, all): Fade => ({
                    time: sec(x),
                    opacity: num(x, 'opacity', 1),
                    ease: !!num(x, 'ease', 0) && i + 1 < all.length,
                    nextTime: all[i + 1] ? sec(all[i + 1]) : 0,
                    nextOpacity: all[i + 1] ? num(all[i + 1], 'opacity', 1) : 0,
                }))
            groups.set(e.name!, {
                speed: num(e, 'noteSpeed', 0),
                segments: compileSegments(chain(ref(e, 'head')), byName, sec, timing),
                notes: fades('headNoteHider'),
                connectors: fades('headConnectorHider'),
            })
        }

        const notes = new Map<string, PvNote>()
        for (const e of entities) {
            const direction = num(e, 'direction', -1)
            const kind = (
                { TapNote: 'tap', HoldStartNote: 'hold', HoldTickNote: 'tick', IgnoredNote: 'tick', FlickNote: ['left', 'right', 'up', 'down'][direction] } as Record<string, PvNote['kind']>
            )[e.archetype]
            if (!kind) continue
            const group = groups.get(ref(e, 'group'))!
            const time = sec(e)
            const n: PvNote = {
                id: +e.name!, time, lane: num(e, 'lane', 0), group, target: targetTime(group, time), hidden: e.archetype === 'IgnoredNote', kind,
                sprite: { tap: 'timeline_tap', hold: 'timeline_hold_start', tick: 'timeline_hold_step_normal' }[kind as 'tap'] ?? 'timeline_flick_' + kind,
            }
            notes.set(e.name!, n)
            this.notes.push(n)
        }
        for (const e of entities) {
            const at = (k: string) => notes.get(ref(e, k))!
            if (e.archetype === 'SimLine') this.sims.push([at('l'), at('r')])
            if (e.archetype === 'HoldConnector' && !item(e, 'prev')) {
                const all = [at('head'), ...chain(e.name!).map((c) => notes.get(ref(c, 'tail'))!)]
                const times = all.map((n) => n.time)
                this.holds.push({ chain: all, first: Math.min(...times), last: Math.max(...times) })
            }
        }
        this.notes.sort((a, b) => a.time - b.time)
        this.hits = this.notes.filter((n) => !n.hidden)
        this.waypoints = ofKind(score, 'wp').sort((a, b) => a.tick - b.tick).map((w) => ({ time: timing.toSec(w.tick), name: w.name }))
    }

    /** Lifetime position: -1 at the portal, 0 on the line. */
    private place(n: PvNote, now: number, speed: number) {
        return (moment(n.group, now).scaled - n.target) / (5 / (n.group.speed || speed))
    }

    /** The judgment line and the receptors, which never change while the song plays. */
    static drawBoard(ctx: CanvasRenderingContext2D, w: number, h: number) {
        const { sh, px, cx, cy, R, point } = layout(w, h)
        ctx.lineCap = 'round'
        ctx.beginPath()
        ctx.arc(cx, cy, R, Math.PI / 2 - 4 * LANE_ANGLE, Math.PI / 2 + 4 * LANE_ANGLE)
        ctx.strokeStyle = 'rgba(140,225,255,0.22)'
        ctx.lineWidth = 10 * px
        ctx.stroke()
        ctx.strokeStyle = 'rgba(235,245,255,0.86)'
        ctx.lineWidth = 3.5 * px
        ctx.stroke()
        const ball = stageArt('lane_ball')
        for (let l = -4; l <= 4; l++) put(ctx, ball, ...point(l, 1), sh * 0.051 * 1.875 * settings.pvBallSize)
    }

    draw(ctx: CanvasRenderingContext2D, w: number, h: number, now: number, o: DrawOptions = {}) {
        const { sh, sw, left, top, px, cx, cy, R, point } = layout(w, h)
        const speed = settings.pvSpeed
        if (o.board !== false) Stage.drawBoard(ctx, w, h)
        // Particles shrink a lot and would flicker without it
        ctx.imageSmoothingQuality = 'medium'
        ctx.lineCap = 'round'

        this.drawEffects(ctx, now, sh, point, o.from ?? -Infinity)
        this.drawConnectors(ctx, now, sh, R, speed, point)

        const portal = stageArt('spawn')
        if (portal) put(ctx, portal, cx, cy, sh * 0.068 * 1.42 * (portal.naturalWidth / 200))
        this.drawSpray(ctx, now, sh, point, o.from ?? -Infinity)

        const visible: { n: PvNote; t: number }[] = []
        for (let i = upperBound(this.notes, now); i < this.notes.length; i++) {
            const n = this.notes[i]
            if (n.hidden || n.time < (o.from ?? -Infinity)) continue
            const t = this.place(n, now, speed)
            if (t >= -1 && t <= FAR) visible.push({ n, t })
        }
        const shown = new Map(visible.map((v) => [v.n, v.t]))

        for (const [l, r] of this.sims) {
            const t = shown.get(l)
            if (t === undefined || !shown.has(r)) continue
            const a = Math.min(moment(l.group, now).notes, moment(r.group, now).notes)
            if (a <= 0.01) continue
            const pos = approachPos(t)
            ctx.globalAlpha = 0.92 * a
            ctx.strokeStyle = '#fff'
            ctx.lineWidth = (2 + 2.8 * pos) * px
            ctx.beginPath()
            ctx.arc(cx, cy, Math.max(0, R * pos), Math.PI / 2 - r.lane * LANE_ANGLE, Math.PI / 2 - l.lane * LANE_ANGLE)
            ctx.stroke()
        }

        visible.sort((a, b) => a.t - b.t)
        for (const { n, t } of visible) {
            const a = moment(n.group, now).notes
            if (a <= 0.01) continue
            ctx.globalAlpha = a
            put(ctx, sprite(n.sprite, settings.pvNoteskin), ...point(n.lane, approachPos(t)), sh * 0.135 * approachSize(t) * settings.pvNoteSize * (n.kind === 'tick' ? 0.7 : 1))
        }
        ctx.globalAlpha = 1
        this.drawHud(ctx, now, left, top, sw, sh, px, o)
    }

    private drawConnectors(ctx: CanvasRenderingContext2D, now: number, sh: number, _R: number, speed: number, point: (l: number, p: number) => [number, number]) {
        // What is small on screen needs fewer pieces to look round
        const fine = Math.min(1, Math.sqrt(sh / 720))
        for (const { chain, last } of this.holds) {
            if (last <= now) continue
            // One path per opacity, so joints do not show through
            let run: [number, number, number][] = []
            let alpha = 0
            const flush = () => {
                if (run.length > 1 && alpha > 0.01) ribbon(ctx, run, alpha)
                run = []
            }
            for (let i = 0; i + 1 < chain.length; i++) {
                const [a, b] = [chain[i], chain[i + 1]]
                if (a.time <= now && b.time <= now) {
                    flush()
                    continue
                }
                let [ta, tb, la, lb] = [this.place(a, now, speed), this.place(b, now, speed), a.lane, b.lane]
                if (a.time <= now) {
                    la = Math.abs(tb - ta) > 1e-6 ? remap(ta, tb, a.lane, b.lane, 0) : a.lane
                    ta = 0
                }
                const active = moment(a.group, now).connectors * settings.pvConnectorOpacity
                if ((ta <= -1 && tb <= -1) || (ta >= FAR && tb >= FAR)) {
                    flush()
                    continue
                }
                const cut = (t0: number, l0: number, t1: number, l1: number, limit: number): [number, number] => [limit, lerp(l0, l1, (limit - t0) / (t1 - t0))]
                if (ta < -1) [ta, la] = cut(ta, la, tb, lb, -1)
                else if (ta > FAR) [ta, la] = cut(ta, la, tb, lb, FAR)
                const open = tb < -1 || tb > FAR
                if (tb < -1) [tb, lb] = cut(tb, lb, ta, la, -1)
                else if (tb > FAR) [tb, lb] = cut(tb, lb, ta, la, FAR)
                if (Math.abs(active - alpha) > 1e-3) flush()
                alpha = active
                const steps = la === lb ? 6 : Math.max(6, Math.ceil(18 * fine * Math.min(1, Math.sqrt(Math.abs(tb - ta) * 2))))
                for (let s = run.length ? 1 : 0; s <= steps; s++) {
                    const t = lerp(ta, tb, s / steps)
                    run.push([...point(lerp(la, lb, s / steps), approachPos(t)), sh * 0.135 * approachSize(t) * settings.pvNoteSize * 0.42])
                }
                if (open) flush()
            }
            flush()
        }
        ctx.globalAlpha = 1
    }

    private drawEffects(ctx: CanvasRenderingContext2D, now: number, sh: number, point: (l: number, p: number) => [number, number], from: number) {
        const unit = sh * 0.084 * settings.pvParticleSize
        const colors = particles()
        let i = upperBound(this.hits, now)
        while (--i >= 0 && now - this.hits[i].time < 0.38) {
            const n = this.hits[i]
            if (n.time < from) break
            const small = n.kind === 'tick'
            const age = now - n.time
            const t = age / (small ? 0.3 : 0.38)
            const flick = !['tap', 'hold', 'tick'].includes(n.kind)
            if (t > 1) continue
            const [ring, star] = colors[n.kind]
            const [x, y] = point(n.lane, 1)
            const u = unit * (small ? 0.6 : 1)
            const grow = flick ? (t >= 1 ? 1 : 1 - 2 ** (-10 * t)) : 1 - (1 - t) ** 3
            const soft = 1 - (1 - Math.cos(Math.PI * t)) / 2
            const put = (name: string, half: number, alpha: number, color?: string) => {
                const img = tinted(name, color)
                if (!img) return
                ctx.globalAlpha = clamp(alpha, 0, 1)
                ctx.drawImage(img, x - half, y - half, half * 2, half * 2)
            }
            put('particle_glow_orb', lerp(0.432, 1.62, grow) * u, 1 - t)
            put('particle_ring_thick', lerp(0.7812, 2.9295, grow) * u, soft, ring)
            put('particle_ring_thin', lerp(0.60984, 2.2869, grow) * u, soft)
            const spread = 1 - (1 - t) ** 2
            const stars = [tinted('particle_star'), tinted('particle_star', star)]
            ctx.globalAlpha = 1 - t ** 3
            for (let g = 0; g < 2; g++) {
                const img = stars[g]
                if (!img) continue
                for (let k = 0; k < (small ? 4 : 8); k++) {
                    const seed = n.id * 977 + g * 131 + k * 37 + 1
                    const angle = hash(seed) * 2 * Math.PI
                    const d0 = 1 + 0.3 * (k % 4)
                    const d = lerp(d0, d0 + 2, spread) * u * settings.pvSpray
                    const half = 0.25 * (0.35 + 0.65 * hash(seed + 7919)) * u
                    ctx.drawImage(img, x + Math.cos(angle) * d - half, y + Math.sin(angle) * d - half, half * 2, half * 2)
                }
            }
            const slice = flick && age < 0.3 ? tinted('particle_slice') : undefined
            if (slice) {
                const s = age / 0.3
                const e = 1 - (1 - s) ** 4
                ctx.save()
                ctx.translate(x, y)
                if (n.kind === 'up' || n.kind === 'down') ctx.rotate(Math.PI / 2)
                ctx.globalAlpha = 1 - s * s
                const [hw, hh] = [lerp(2, 6, e) * unit, lerp(0.1, 0.3, e) * unit]
                ctx.drawImage(slice, -hw, -hh, hw * 2, hh * 2)
                ctx.restore()
            }
        }
        ctx.globalAlpha = 1
    }

    /** Where a hold crosses the judgment line at a time. */
    private laneAt(chain: PvNote[], time: number) {
        const k = chain.findIndex((n, i) => i && n.time > time && chain[i - 1].time <= time)
        if (k < 1) return
        const [a, b] = [chain[k - 1], chain[k]]
        const [ta, tb] = [this.place(a, time, settings.pvSpeed), this.place(b, time, settings.pvSpeed)]
        return Math.abs(tb - ta) > 1e-6 ? remap(ta, tb, a.lane, b.lane, 0) : a.lane
    }

    /**
     * Stars that shoot from held notes towards the sphere, measured frame by frame in a recording of Sonolus:
     * side by side in the direction of the lane, fast at first, until about 80% of the way to the sphere.
     */
    private drawSpray(ctx: CanvasRenderingContext2D, now: number, sh: number, point: (l: number, p: number) => [number, number], from: number) {
        const unit = sh * 0.084 * settings.pvParticleSize
        const stars = [tinted('particle_star'), tinted('particle_star', particles().hold[1])]
        for (const { chain, first, last } of this.holds) {
            if (first > now || last <= now - SPRAY_LIFE || chain[0].time < from) continue
            for (let slot = Math.floor((now - SPRAY_LIFE) / SPRAY_EVERY); slot * SPRAY_EVERY <= now; slot++)
                for (const [i, img] of stars.entries()) {
                    const seed = chain[0].id * 1301 + slot * 97 + i * 31
                    const born = (slot + hash(seed + 1)) * SPRAY_EVERY
                    const age = (now - born) / SPRAY_LIFE
                    if (!img || age < 0 || age >= 1 || born < first) continue
                    // Each star keeps the way it was sent, wherever the hold goes meanwhile
                    const lane = this.laneAt(chain, born)
                    if (lane === undefined) continue
                    const [x0, y0] = point(lane, 1)
                    const [x1, y1] = point(lane, 0)
                    const length = Math.hypot(x1 - x0, y1 - y0)
                    const [dx, dy] = [(x1 - x0) / length, (y1 - y0) / length]
                    const side = lerp(-1.65, 1.65, hash(seed + 1013)) * unit
                    const start = lerp(-0.08, 0.025, hash(seed + 2719))
                    const along = (start + 0.62 * settings.pvSpray * (1 - (1 - age) ** 3)) * sh
                    const half = lerp(0.25, 0.1, age ** 3) * lerp(0.35, 1, hash(seed + 4999)) * unit
                    ctx.globalAlpha = 1 - age ** 3
                    ctx.drawImage(img, x0 + dx * along - dy * side - half, y0 + dy * along + dx * side - half, half * 2, half * 2)
                }
        }
        ctx.globalAlpha = 1
    }

    private drawHud(ctx: CanvasRenderingContext2D, now: number, left: number, top: number, sw: number, sh: number, px: number, o: DrawOptions) {
        const font = '"Noto Sans", "Noto Sans JP", system-ui, sans-serif'
        if (o.waypoints !== false) {
            const w = this.waypoints.findLast((x) => x.time <= now)
            if (w?.name) {
                const size = Math.max(11, 22 * px)
                ctx.font = `600 ${size}px ${font}`
                ctx.textAlign = 'left'
                ctx.textBaseline = 'middle'
                const width = ctx.measureText(w.name).width
                ctx.fillStyle = 'rgba(10,16,28,0.69)'
                ctx.beginPath()
                ctx.roundRect(left + 10 * px, top + 14 * px, width + 24 * px, size * 1.6, 6 * px)
                ctx.fill()
                ctx.fillStyle = '#f2f8ff'
                ctx.fillText(w.name, left + 22 * px, top + 14 * px + size * 0.8)
            }
        }
        const combo = upperBound(this.hits, now) - (o.from !== undefined ? this.hits.findIndex((n) => n.time >= o.from!) : 0)
        if (combo > 0) {
            const x = left + sw * 0.87
            const y = top + sh * 0.14
            const [big, small] = [Math.max(20, 64 * px), Math.max(9, 20 * px)]
            // Blurred shadows are slow, so the number is only painted when it changes
            const [w, h] = [Math.ceil(big * 4 + 16), Math.ceil(big * 1.02 + small * 1.6 + 16)]
            const [x0, y0] = [Math.floor(x - w / 2), Math.floor(y - 8)]
            const key = [combo, x - x0, y - y0, w, h, px].join()
            const canvas = (this.combo.canvas ??= document.createElement('canvas'))
            if (key !== this.combo.key) {
                this.combo.key = key
                if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h })
                const c = canvas.getContext('2d')!
                c.clearRect(0, 0, w, h)
                c.textAlign = 'center'
                c.textBaseline = 'top'
                c.shadowColor = 'rgba(0,0,0,0.7)'
                c.shadowBlur = 4 * px
                c.fillStyle = '#f8fcff'
                c.font = `700 ${big}px ${font}`
                c.fillText(String(combo), x - x0, y - y0)
                c.font = `600 ${small}px ${font}`
                c.fillText('COMBO', x - x0, y - y0 + big * 1.02)
            }
            ctx.drawImage(canvas, x0, y0)
        }
    }
    private readonly combo: { canvas?: HTMLCanvasElement; key: string } = { key: '' }
    /** For when the browser threw its pictures away. */
    forget() {
        this.combo.key = ''
    }
}

const layout = (w: number, h: number) => {
    const sh = Math.min(h, (w * 9) / 16)
    const sw = (sh * 16) / 9
    const top = (h - sh) / 2
    const [cx, cy, R] = [w / 2, top + sh * 0.098, sh * 0.822]
    const point = (lane: number, pos: number): [number, number] => [cx + Math.sin(lane * LANE_ANGLE) * R * pos, cy + Math.cos(lane * LANE_ANGLE) * R * pos]
    return { sh, sw, left: (w - sw) / 2, top, px: sh / 720, cx, cy, R, point }
}
const put = (ctx: CanvasRenderingContext2D, img: HTMLImageElement | undefined, x: number, y: number, half: number) => {
    if (img && half > 0.5) ctx.drawImage(fitted(img, half * 2), x - half, y - half, half * 2, half * 2)
}
const stageArt = (n: string) => image(`textures/stageskins/${settings.pvStage}/${n}.png`)

export interface DrawOptions {
    waypoints?: boolean
    /** False where the board is already there. */
    board?: boolean
    /** Leaves out everything before this time, for exports that start mid-song. */
    from?: number
}

const compileSegments = (chain: Entity[], byName: Map<string, Entity>, sec: (e: Entity) => number, timing: Timing) => {
    const own = (e?: Entity) => (e ? { time: sec(e), scale: num(e, '#TIMESCALE', 1), ease: !!num(e, 'ease', 0) && !!item(e, 'next') } : undefined)
    const segments = chain.map((e): Segment => {
        const s: Segment = { time: sec(e), scaled: 0, skip: 0, late: false, scale: 1, ease: false, nextTime: 0, nextScale: 0 }
        if (e.archetype === 'TimeScaleChange') return { ...s, ...own(e)! }
        const prev = own(byName.get(ref(e, 'prevTimeScaleChange')))
        const next = own(byName.get(ref(e, 'nextTimeScaleChange')))
        if (prev && next) {
            s.scale = prev.ease ? remap(prev.time, next.time, prev.scale, next.scale, s.time) : prev.scale
            s.ease = prev.ease
        } else s.scale = (prev ?? next)?.scale ?? 1
        s.skip = (num(e, 'skip', 0) * 60) / timing.bpmAt(num(e, '#BEAT', 0) * TICKS_PER_BEAT).bpm
        s.late = num(e, 'mode', 0) === 1
        return s
    })
    segments.forEach((s, i) => {
        if (!i) s.scaled = s.time * s.scale
        const next = segments[i + 1]
        if (!next) return void (s.ease = false)
        s.nextTime = next.time
        s.nextScale = next.scale
        next.scaled = scaledIn(next.time, s)
    })
    return segments
}

const ribbon = (ctx: CanvasRenderingContext2D, p: [number, number, number][], alpha: number) => {
    const l: [number, number][] = []
    const r: [number, number][] = []
    for (let i = 0; i < p.length; i++) {
        const a = p[Math.max(0, i - 1)]
        const b = p[Math.min(p.length - 1, i + 1)]
        const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
        const d = Math.hypot(dx, dy) || 1
        const [nx, ny] = [(-dy / d) * p[i][2], (dx / d) * p[i][2]]
        l.push([p[i][0] + nx, p[i][1] + ny])
        r.push([p[i][0] - nx, p[i][1] - ny])
    }
    const z = p.length - 1
    ctx.globalAlpha = alpha
    ctx.fillStyle = '#d9e6fa'
    ctx.beginPath()
    l.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
    const cap = Math.atan2(l[z][1] - p[z][1], l[z][0] - p[z][0])
    ctx.arc(p[z][0], p[z][1], p[z][2], cap, cap - Math.PI, true)
    for (let i = z; i >= 0; i--) ctx.lineTo(...r[i])
    const back = Math.atan2(r[0][1] - p[0][1], r[0][0] - p[0][0])
    ctx.arc(p[0][0], p[0][1], p[0][2], back, back - Math.PI, true)
    ctx.fill('nonzero')
}

/** [ring, star] colors of MMW4A's hit effects. */
const BLUE = ['#0050ff', '#2690ff']
const GREEN = ['#40ff40', '#01c320']
const ORANGE = ['#ff8000', '#ffb46f']
/** Colors of taps, holds and right flicks where a skin swaps them. The other flicks look alike in all skins. */
const SWAPPED: Record<string, string[][] | undefined> = {
    WhiteVoidA: [BLUE, ORANGE, GREEN],
    WhiteVoidC: [GREEN, ORANGE, BLUE],
    WhiteVoidD: [ORANGE, GREEN, BLUE],
}
const particles = (): Record<PvNote['kind'], string[]> => {
    const [tap, hold, right] = SWAPPED[settings.pvNoteskin] ?? [BLUE, GREEN, ORANGE]
    return { tap, hold, tick: hold, right, left: ['#ff0000', '#fb7373'], up: ['#ff0080', '#fb73b7'], down: ['#8000ff', '#b773fb'] }
}
const tints = new Map<string, HTMLCanvasElement>()
export const forgetTints = () => tints.clear()
const tinted = (name: string, color?: string) => {
    const img = image(`textures/preview/${name}.png`)
    if (!img || !color) return img
    const key = name + color
    let c = tints.get(key)
    if (!c) {
        c = document.createElement('canvas')
        c.width = img.naturalWidth
        c.height = img.naturalHeight
        const x = c.getContext('2d')!
        x.drawImage(img, 0, 0)
        x.globalCompositeOperation = 'multiply'
        x.fillStyle = color
        x.fillRect(0, 0, c.width, c.height)
        x.globalCompositeOperation = 'destination-in'
        x.drawImage(img, 0, 0)
        tints.set(key, c)
    }
    return c
}

const upperBound = (a: PvNote[], t: number) => {
    let lo = 0
    let hi = a.length
    while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (a[mid].time <= t) lo = mid + 1
        else hi = mid
    }
    return lo
}
const hash = (n: number) => {
    let x = n | 0
    x ^= x >>> 16
    x = Math.imul(x, 0x7feb352d)
    x ^= x >>> 15
    x = Math.imul(x, 0x846ca68b)
    x ^= x >>> 16
    return (x & 0xffffff) / 0x1000000
}

export const PREVIEW_ASSETS = () => [
    ...['particle_glow_orb', 'particle_ring_thick', 'particle_ring_thin', 'particle_slice', 'particle_star'].map((n) => `textures/preview/${n}.png`),
    ...['lane_ball', 'spawn'].map((n) => `textures/stageskins/${settings.pvStage}/${n}.png`),
    ...['tap', 'hold_start', 'hold_step_normal', 'flick_up', 'flick_down', 'flick_left', 'flick_right'].map((n) => `textures/timeline/${settings.pvNoteskin}/timeline_${n}.png`),
    'textures/preview/default_bg.jpg',
]
export type { DataItem }
