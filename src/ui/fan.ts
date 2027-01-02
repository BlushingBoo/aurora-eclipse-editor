import { glyph, GlyphName } from './glyphs'
import { h } from './dom'
import { keepPicture, picture } from './picture'
import { uiScale } from './scale'

export interface Choice {
    id: string
    label: string
    /** Picture inside the orb. */
    img?: string
    /** Or a drawn one. */
    glyph?: GlyphName
    /** Text inside the orb when there is no picture. */
    text?: string
    color?: string
    disabled?: boolean
}
export interface FanOptions {
    label: () => string
    face: () => Node
    /** From the button outwards. `undefined` leaves a gap. */
    rows: () => (Choice | undefined)[][]
    /** Every choice sits right behind the one before it in the inner row. */
    aligned?: boolean
    /** At the bottom of the screen, every row starts as far to the side as it can instead of around the middle. */
    lean?: boolean
    /** Two rows that wind around the button, straight beside it at first where it is at the bottom of the screen. The outer one comes as close as the inner one lets it. */
    wrap?: boolean
    /** The inner row spans the half circle around the button. */
    half?: boolean
    /** Four choices around the finger, picked by direction: up, left, down, right. A fifth sits between up and left. */
    cross?: boolean
    /** The finger slides over a choice, or off all of them. */
    hover?: (id?: string) => void
    /** The finger lifts on a choice, or taps it in a fan that was left open. */
    choose: (id: string, tapped: boolean) => void
    /** The button was tapped without sliding. Return true when that was handled. */
    tap?: () => boolean
    /** The button was tapped twice in a row. */
    twice?: () => void
    /** The finger rests on the button with no choice under it. */
    hold?: (on: boolean) => void
    /** Something was done while holding, so letting go should not pin the fan. */
    used?: () => boolean
    side: 'left' | 'right'
    /** The finger comes down, and nothing has changed yet. */
    press?: () => void
    /** What the button itself stands for: held while the finger rests on it, and there to be tapped once the fan stays open. */
    own?: () => Choice
}

// All of these shrink with the buttons on small screens
let [ORB, GAP, FIRST, REACH, CROSS, CORNER, UNIT] = [50, 60, 84, 40, 58, 64, 1]
const fitScreen = () => {
    UNIT = uiScale()
    ;[ORB, GAP, FIRST, REACH, CROSS, CORNER] = [50, 60, 84, 40, 58, 64].map((v) => v * UNIT)
}

let openFan: Fan | undefined
export const closeFans = () => openFan?.close()

/**
 * A button that fans out like an on-screen joystick. Press, slide to a choice,
 * let go. A plain tap keeps the fan open so a choice can be tapped instead.
 */
export class Fan {
    readonly el: HTMLButtonElement
    private layer?: HTMLElement
    private orbs: { choice: Choice; x: number; y: number; el: HTMLElement }[] = []
    private pointer?: number
    private origin = { x: 0, y: 0 }
    private pressed = 0
    private tapped = -Infinity
    private second = false
    private current?: string
    private moved = false
    /** The first choices are so near that a press off the middle could touch one. */
    private near = false
    /** Middle of a cross that opened around its button. */
    private centered?: { x: number; y: number }

    constructor(private o: FanOptions) {
        this.el = h('button', { type: 'button', className: 'fan-btn' })
        this.refresh()
        this.el.addEventListener('pointerdown', (e) => this.down(e))
        this.el.addEventListener('pointermove', (e) => this.move(e))
        this.el.addEventListener('pointerup', (e) => this.up(e))
        this.el.addEventListener('pointercancel', () => this.close())
        this.el.addEventListener('contextmenu', (e) => e.preventDefault())
        this.el.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false })
        this.el.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return
            e.preventDefault()
            e.stopPropagation()
            if (this.layer) this.close()
            else {
                this.open()
                this.pin()
            }
        })
    }
    preload() {
        for (const c of this.o.rows().flat()) if (c?.img) keepPicture(c.img)
    }
    refresh() {
        this.el.replaceChildren(h('span', { className: 'face' }, this.o.face()), h('span', { className: 'cap' }, this.o.label()))
        this.el.setAttribute('aria-label', this.o.label())
    }

    private down(e: PointerEvent) {
        if (e.button) return
        e.preventDefault()
        if (this.layer) return this.isTwice() ? this.runTwice() : this.close()
        this.el.setPointerCapture(e.pointerId)
        this.pointer = e.pointerId
        this.origin = { x: e.clientX, y: e.clientY }
        this.pressed = performance.now()
        this.moved = false
        this.second = this.isTwice()
        this.o.press?.()
        this.open()
        this.o.hold?.(true)
        this.o.hover?.(this.o.own?.().id)
    }
    private move(e: PointerEvent) {
        if (e.pointerId !== this.pointer) return
        const [dx, dy] = [e.clientX - this.origin.x, e.clientY - this.origin.y]
        if (Math.hypot(dx, dy) < 3 && !this.moved) return
        if (Math.hypot(dx, dy) > 14) this.moved = true
        this.hover(this.find(e.clientX, e.clientY))
    }
    private find(x: number, y: number) {
        if (this.centered) {
            // Judged from the middle of the pad. A press is rarely right in the middle, so
            // that offset fades in with the slide instead of picking a side by itself
            const moved = Math.hypot(x - this.origin.x, y - this.origin.y)
            const off = Math.max(0, 1 - moved / 90)
            const dx = x - this.centered.x - (this.origin.x - this.centered.x) * off
            const dy = y - this.centered.y - (this.origin.y - this.centered.y) * off
            if (Math.hypot(dx, dy) < 22) return
            // The corner choice is not a direction: the finger has to be out there, past the four around the middle
            const [ax, ay] = [this.centered.x - x, this.centered.y - y]
            const inside = 40 * UNIT
            if (this.orbs[4] && ax > inside && ay > inside && Math.hypot(ax, ay) > 68 * UNIT && Math.abs(Math.atan2(ay, ax) - Math.PI / 4) < 0.4)
                return this.orbs[4].choice.id
            return this.orbs[Math.abs(dy) > Math.abs(dx) ? (dy < 0 ? 0 : 2) : dx < 0 ? 1 : 3].choice.id
        }
        if (this.near && !this.moved) return
        let best: string | undefined
        let distance = REACH
        for (const orb of this.orbs) {
            const d = Math.hypot(orb.x - x, orb.y - y)
            if (d < distance && !orb.choice.disabled) [best, distance] = [orb.choice.id, d]
        }
        return best
    }
    private hover(id?: string) {
        if (id === this.current) return
        this.current = id
        for (const orb of this.orbs) orb.el.classList.toggle('on', orb.choice.id === id)
        this.o.hover?.(id ?? this.o.own?.().id)
        this.o.hold?.(!id)
    }
    private up(e: PointerEvent) {
        if (e.pointerId !== this.pointer) return
        this.pointer = undefined
        const id = this.current
        if (id) {
            this.close()
            this.o.choose(id, false)
        } else if (!this.moved && performance.now() - this.pressed < 400 && !this.o.used?.()) {
            if (this.second) return this.runTwice()
            this.tapped = performance.now()
            if (this.o.tap?.()) this.close()
            else this.pin()
        } else this.close()
    }
    private isTwice() {
        return !!this.o.twice && performance.now() - this.tapped < 380
    }
    private runTwice() {
        this.tapped = -Infinity
        this.close()
        this.o.twice!()
    }
    /** Leaves the fan open for tapping. */
    private pin() {
        const layer = this.layer!
        this.o.hold?.(false)
        layer.classList.add('pinned')
        const own = this.o.own?.()
        if (own) {
            // Under the finger, so tapping the same spot again picks it
            this.o.hover?.(undefined)
            const c = this.center()
            this.addOrb(own, c.x, Math.min(innerHeight - ORB / 2 - 12, c.y))
        }
        layer.addEventListener('pointerdown', (e) => {
            if (e.target !== layer) return
            // The open fan covers its button, so the second tap lands here
            const r = this.el.getBoundingClientRect()
            const on = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom
            if (on && this.isTwice()) {
                e.preventDefault()
                this.runTwice()
            } else this.close()
        })
        for (const orb of this.orbs)
            orb.el.addEventListener('click', () => {
                if (orb.choice.disabled) return
                this.close()
                this.o.choose(orb.choice.id, true)
            })
        this.orbs[0]?.el.focus()
        layer.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                e.stopPropagation()
                this.close()
                this.el.focus()
            }
        })
    }

    private open() {
        closeFans()
        openFan = this
        this.el.classList.add('open')
        fitScreen()
        const rows = this.o.rows()
        this.near = false
        this.layer = h('div', { className: 'fan-layer' })
        const spots = this.o.cross ? this.crossSpots() : this.arcSpots(rows)
        this.orbs = []
        rows.flat().forEach((choice, i) => {
            if (!choice) return
            this.addOrb(choice, ...spots[i])
        })
        document.body.append(this.layer)
    }
    private addOrb(choice: Choice, x: number, y: number) {
        const el = h(
            'button',
            { type: 'button', className: 'orb', disabled: !!choice.disabled, style: `left:${x}px;top:${y}px;${choice.color ? `--orb:${choice.color}` : ''}` },
            h('span', { className: 'ball' }, choice.img ? picture(choice.img) : choice.glyph ? glyph(choice.glyph) : (choice.text ?? '')),
            h('span', { className: 'cap' }, choice.label),
        )
        this.layer!.append(el)
        this.orbs.push({ choice, x, y, el })
    }
    close() {
        if (!this.layer) return
        this.layer.remove()
        this.layer = undefined
        this.orbs = []
        this.pointer = undefined
        this.current = undefined
        this.el.classList.remove('open')
        if (openFan === this) openFan = undefined
        this.o.hover?.(undefined)
        this.o.hold?.(false)
    }

    private center() {
        const r = this.el.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    }
    private crossSpots(): [number, number][] {
        const c = this.center()
        const pad = CROSS + ORB / 2 + 6
        const y = Math.min(innerHeight - pad, Math.max(pad, c.y))
        const fits = c.x >= pad && c.x <= innerWidth - pad && Math.abs(y - c.y) < 20
        this.centered = fits ? { x: c.x, y } : undefined
        // At the edge of the screen the cross opens beside the button, never under the finger
        const x = fits ? c.x : c.x + (this.o.side === 'left' ? 1 : -1) * (this.el.offsetWidth / 2 + pad)
        return [[x, y - CROSS], [x - CROSS, y], [x, y + CROSS], [x + CROSS, y], [x - CORNER, y - CORNER]]
    }
    /** On a phone held sideways full arcs do not fit, so the choices bow out in short columns. */
    private columnSpots(rows: unknown[][]): [number, number][] {
        const r = this.el.getBoundingClientRect()
        const sign = this.o.side === 'left' ? 1 : -1
        // Each row of choices gets its own column, a little tighter if need be. Where even
        // that does not fit, the columns are filled one after the other
        const longest = Math.max(...rows.map((r) => r.length))
        const tight = Math.min(66 * UNIT, (innerHeight - 16) / longest)
        const whole = tight >= 56 * UNIT
        const step = whole ? tight : 66 * UNIT
        const per = Math.max(3, Math.floor((innerHeight - 16) / step))
        const count = rows.flat().length
        const cols = whole ? rows.map((r) => r.length) : Array.from({ length: Math.ceil(count / per) }, () => per)
        return cols.flatMap((size, col) => Array.from({ length: size }, (_, row) => [col, row, size])).slice(0, count).map(([col, row, size]): [number, number] => {
            const bow = Math.sin(((row + 0.5) / size) * Math.PI) * 26 * UNIT
            const edge = sign > 0 ? r.right : r.left
            return [edge + sign * ((28 + col * 76) * UNIT + bow), innerHeight / 2 - 6 + (row - (size - 1) / 2) * step]
        })
    }
    /**
     * Where there is another row of buttons below, a few choices fit close around the button.
     * The first row starts straight beside it and goes up, which keeps all of it on the thumb's side.
     * The second one is centered behind the first.
     */
    private aroundSpots(rows: unknown[][]): [number, number][] | undefined {
        const c = this.center()
        const sign = this.o.side === 'left' ? 1 : -1
        const room = innerHeight - ORB / 2 - 12 - c.y
        const edge = (sign > 0 ? c.x : innerWidth - c.x) - ORB / 2 - 6
        const radius = (k: number) => CROSS + 4 + GAP * k
        if (room < CROSS - 8 || edge < radius(rows.length - 1)) return
        this.near = true
        return rows.flatMap((row, k) => {
            const r = radius(k)
            const middle = Math.PI - ((GAP / radius(0)) * (rows[0].length - 1)) / 2
            const step = (k ? GAP + 8 : GAP) / r
            return row.map((_, i): [number, number] => {
                const a = middle + step * ((row.length - 1) / 2 - i)
                return [c.x + Math.cos(a) * r * sign, c.y - Math.sin(a) * r]
            })
        })
    }
    /**
     * The first of each row stand side by side. The next and the last of the outer row sit in the first
     * and the last gap of the inner one, and the rest spread evenly between them, as near as they can be.
     */
    private nestedRows(inner: number, outer: number, c: { x: number; y: number }, sign: number, radius: number, from: number, step: number) {
        const spot = (deg: number, r: number): [number, number] => [c.x + Math.cos((deg * Math.PI) / 180) * r * sign, c.y - Math.sin((deg * Math.PI) / 180) * r]
        const first = Array.from({ length: inner }, (_, i) => spot(from - step * i, radius))
        const second = [spot(from, radius + GAP + 6)]
        /** How near the button something can be at an angle without touching the others. */
        const near = (deg: number, others: [number, number][], apart: number) => {
            let r = radius
            while (others.some(([x, y]) => Math.hypot(x - spot(deg, r)[0], y - spot(deg, r)[1]) < apart)) r++
            return r
        }
        const inGap = (gap: number) => {
            let best = { deg: 0, r: Infinity }
            for (let deg = from - step * gap; deg >= from - step * (gap + 1); deg--) {
                const r = near(deg, [...first, ...second], GAP + 4)
                if (r < best.r) best = { deg, r }
            }
            return best
        }
        const [a, b] = [inGap(0), inGap(inner - 2)]
        for (let i = 1; i < outer; i++) {
            const deg = a.deg + ((b.deg - a.deg) * (i - 1)) / (outer - 2)
            second.push(spot(deg, i === 1 ? a.r : i === outer - 1 ? b.r : near(deg, first, GAP - 4)))
        }
        return [first, second]
    }
    /** Arcs around the button that open towards the middle of the screen. */
    private arcSpots(rows: unknown[][]): [number, number][] {
        const c = this.center()
        if (innerHeight < 480 && rows.flat().length > 5) return this.columnSpots(rows)
        const low = c.y > innerHeight * 0.62
        const around = low && this.o.lean && !this.o.wrap && this.aroundSpots(rows)
        if (around) return around
        const sign = this.o.side === 'left' ? 1 : -1
        // Corner buttons sweep a quarter, and further the closer they are to the middle
        const edge = sign > 0 ? c.x : innerWidth - c.x
        const inward = Math.min(1, edge / (innerWidth / 2))
        const { wrap } = this.o
        const [a0, most] = low ? [4, wrap ? 180 : 162] : c.y < innerHeight * 0.3 ? [-80, 25] : [-62, 62]
        // The left thumb should not have to reach over to the right, so there the fans near the middle lean left
        const aim = low ? 48 + (sign > 0 ? 77 : 42) * inward : 0
        const out: [number, number][] = []
        const placed: [number, number][][] = []
        let radius = FIRST
        if (this.o.aligned || wrap) {
            // The outermost row must fit as well
            const last = () => radius + (GAP + 6) * (rows.length - 1)
            const gaps = (wrap ? rows[0].length : Math.max(...rows.map((r) => r.length))) - 1
            const end = () => Math.min(most, (Math.acos(Math.max(-1, Math.min(1, (ORB / 2 + 10 - edge) / last()))) * 180) / Math.PI)
            const sweep = () => (GAP * gaps * 180) / Math.PI / radius
            // Leaning to the side only works with a short arc
            while (sweep() > (low && this.o.lean && !wrap ? Math.min(100, end() - a0) : end() - a0) && radius < 200) radius += 2
            const from = Math.min(end(), Math.max(a0 + sweep(), low && this.o.lean ? 180 : aim + sweep() / 2))
            const step = sweep() / gaps
            if (wrap) placed.push(...this.nestedRows(rows[0].length, rows[1].length, c, sign, radius, from, step))
            else rows.forEach((row, k) =>
                placed.push(
                    row.map((_, i) => {
                        const [a, r] = [((from - step * i) * Math.PI) / 180, radius + (GAP + 6) * k]
                        return [c.x + Math.cos(a) * r * sign, c.y - Math.sin(a) * r]
                    }),
                ),
            )
        } else for (const row of rows) {
            if (this.o.half && row === rows[0]) {
                const a0 = low ? 180 : 90
                radius = Math.max(radius, GAP / 2 / Math.sin(Math.PI / 2 / (row.length - 1)))
                placed.push(
                    row.map((_, i) => {
                        const a = ((a0 - (180 * i) / (row.length - 1)) * Math.PI) / 180
                        return [c.x + Math.cos(a) * radius * sign, c.y - Math.sin(a) * radius]
                    }),
                )
                radius += GAP + 6
                continue
            }
            // Choices sit side by side; only a long row uses the whole sweep
            const gaps = row.length - 1
            // The sweep ends where the screen does, so no two choices get pushed together there
            const end = () => Math.min(most, (Math.acos(Math.max(-1, Math.min(1, (ORB / 2 + 10 - edge) / radius))) * 180) / Math.PI)
            while ((GAP * gaps * 180) / Math.PI / radius > end() - a0) radius += 2
            const a1 = end()
            const step = ((GAP / radius) * 180) / Math.PI
            const half = (step * gaps) / 2
            const mid = Math.min(a1 - half, Math.max(a0 + half, low && this.o.lean ? 180 : aim))
            placed.push(
                row.map((_, i) => {
                    const a = ((mid + half - step * i) * Math.PI) / 180
                    return [c.x + Math.cos(a) * radius * sign, c.y - Math.sin(a) * radius]
                }),
            )
            radius += GAP + 6
        }
        // Keep the whole fan on screen
        const all = placed.flat()
        const pad = ORB / 2 + 6
        const min = Math.min(...all.map((p) => p[1]))
        const max = Math.max(...all.map((p) => p[1]))
        let shift = 0
        if (min < pad) shift = pad - min
        else if (max > innerHeight - pad - 12) shift = innerHeight - pad - 12 - max
        for (const [x, y] of all)
            out.push([Math.min(innerWidth - pad - 4, Math.max(pad + 4, x)), Math.min(innerHeight - pad - 12, Math.max(pad, y + shift))])
        return out
    }
}
