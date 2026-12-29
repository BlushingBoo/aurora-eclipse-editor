import { h } from './dom'

export interface Choice {
    id: string
    label: string
    /** Picture inside the orb. */
    img?: string
    /** Text inside the orb when there is no picture. */
    text?: string
    color?: string
    disabled?: boolean
}
export interface FanOptions {
    label: () => string
    face: () => Node
    rows: () => Choice[][]
    /** Four choices around the finger, picked by direction: up, left, down, right. */
    cross?: boolean
    /** The finger slides over a choice, or off all of them. */
    hover?: (id?: string) => void
    /** The finger lifts on a choice. `held` is false after a plain tap. */
    choose: (id: string) => void
    /** The button was tapped without sliding. Return true when that was handled. */
    tap?: () => boolean
    side: 'left' | 'right'
}

const ORB = 50
const GAP = 58
const FIRST = 92
const REACH = 40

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
    private current?: string
    private moved = false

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
    refresh() {
        this.el.replaceChildren(h('span', { className: 'face' }, this.o.face()), h('span', { className: 'cap' }, this.o.label()))
        this.el.setAttribute('aria-label', this.o.label())
    }

    private down(e: PointerEvent) {
        if (e.button) return
        e.preventDefault()
        if (this.layer) return this.close()
        this.el.setPointerCapture(e.pointerId)
        this.pointer = e.pointerId
        this.origin = { x: e.clientX, y: e.clientY }
        this.pressed = performance.now()
        this.moved = false
        this.open()
    }
    private move(e: PointerEvent) {
        if (e.pointerId !== this.pointer) return
        const [dx, dy] = [e.clientX - this.origin.x, e.clientY - this.origin.y]
        if (Math.hypot(dx, dy) < 3 && !this.moved) return
        if (Math.hypot(dx, dy) > 14) this.moved = true
        this.hover(this.find(e.clientX, e.clientY, dx, dy))
    }
    private find(x: number, y: number, dx: number, dy: number) {
        if (this.o.cross && this.pointer !== undefined) {
            // Near a screen edge the pad shifts inwards, so an orb can end up under the finger
            const under = this.moved && this.orbs.find((o) => Math.hypot(o.x - x, o.y - y) < 14)
            if (under) return under.choice.id
            if (Math.hypot(dx, dy) < 18) return
            return this.orbs[Math.abs(dy) > Math.abs(dx) ? (dy < 0 ? 0 : 2) : dx < 0 ? 1 : 3].choice.id
        }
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
        this.o.hover?.(id)
    }
    private up(e: PointerEvent) {
        if (e.pointerId !== this.pointer) return
        this.pointer = undefined
        const id = this.current
        if (id) {
            this.close()
            this.o.choose(id)
        } else if (!this.moved && performance.now() - this.pressed < 400) {
            if (this.o.tap?.()) this.close()
            else this.pin()
        } else this.close()
    }
    /** Leaves the fan open for tapping. */
    private pin() {
        const layer = this.layer!
        layer.classList.add('pinned')
        layer.addEventListener('pointerdown', (e) => {
            if (e.target === layer) this.close()
        })
        for (const orb of this.orbs)
            orb.el.addEventListener('click', () => {
                if (orb.choice.disabled) return
                this.close()
                this.o.choose(orb.choice.id)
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
        const rows = this.o.rows()
        this.layer = h('div', { className: 'fan-layer' })
        const spots = this.o.cross ? this.crossSpots() : this.arcSpots(rows)
        this.orbs = rows.flat().map((choice, i) => {
            const [x, y] = spots[i]
            const el = h(
                'button',
                { type: 'button', className: 'orb', disabled: !!choice.disabled, style: `left:${x}px;top:${y}px;${choice.color ? `--orb:${choice.color}` : ''}` },
                h('span', { className: 'ball' }, choice.img ? h('img', { src: choice.img, alt: '', draggable: false }) : (choice.text ?? '')),
                h('span', { className: 'cap' }, choice.label),
            )
            this.layer!.append(el)
            return { choice, x, y, el }
        })
        document.body.append(this.layer)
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
    }

    private center() {
        const r = this.el.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
    }
    private crossSpots(): [number, number][] {
        const c = this.center()
        const r = 66
        const x = Math.min(innerWidth - r - ORB / 2 - 6, Math.max(r + ORB / 2 + 6, c.x))
        const y = Math.min(innerHeight - r - ORB / 2 - 12, Math.max(r + ORB / 2 + 6, c.y))
        return [[x, y - r], [x - r, y], [x, y + r], [x + r, y]]
    }
    /** On a phone held sideways full arcs do not fit, so the choices bow out in short columns. */
    private columnSpots(count: number): [number, number][] {
        const r = this.el.getBoundingClientRect()
        const sign = this.o.side === 'left' ? 1 : -1
        const step = 66
        const per = Math.max(3, Math.floor((innerHeight - 16) / step))
        return Array.from({ length: count }, (_, i): [number, number] => {
            const col = Math.floor(i / per)
            const row = i % per
            const bow = Math.sin(((row + 0.5) / per) * Math.PI) * 26
            const edge = sign > 0 ? r.right : r.left
            return [edge + sign * (28 + col * 76 + bow), innerHeight / 2 - 6 + (row - (per - 1) / 2) * step]
        })
    }
    /** Arcs around the button that open towards the middle of the screen. */
    private arcSpots(rows: Choice[][]): [number, number][] {
        const c = this.center()
        if (innerHeight < 480 && rows.flat().length > 5) return this.columnSpots(rows.flat().length)
        const low = c.y > innerHeight * 0.62
        const sign = this.o.side === 'left' ? 1 : -1
        // Corner buttons sweep a quarter, buttons halfway up the side sweep wider
        const [a0, a1] = low ? [4, 92] : c.y < innerHeight * 0.3 ? [-80, 25] : [-62, 62]
        const out: [number, number][] = []
        const placed: [number, number][][] = []
        let radius = FIRST
        for (const row of rows) {
            const span = ((a1 - a0) * Math.PI) / 180
            radius = Math.max(radius, row.length > 1 ? (GAP * (row.length - 1)) / span : 0)
            placed.push(
                row.map((_, i) => {
                    const a = ((a1 - (row.length > 1 ? ((a1 - a0) * i) / (row.length - 1) : (a1 - a0) / 2)) * Math.PI) / 180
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
