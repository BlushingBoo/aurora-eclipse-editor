import { t } from '../i18n'
import { h, icon, iconButton, IconName } from './dom'

const TRACK = 170
/** How long minus and plus are held before they repeat, and how fast they do then, in ms. */
const [HOLD, REPEAT] = [400, 70]
interface Dial {
    name: string
    icon: IconName
    get: () => number
    set: (v: number) => void
    show: (v: number) => string
    /** Where a value sits on the slider, from 0 to 1, and back. */
    toPart: (v: number) => number
    toValue: (part: number) => number
    /** The next value from the minus and plus buttons. */
    step: (v: number, way: -1 | 1) => number
    /** The usual value. It gets a line on the slider and a button that goes back to it. */
    normal?: number
}

/** A line on a slider at a part from 0 to 1. */
export const marked = (slider: HTMLElement, part: number) => h('div', { className: 'marked', style: `--at:${part}` }, slider)

/**
 * Shows a value and changes it: press and slide sideways, or tap for a slider that
 * stays until something else is tapped.
 */
export const dialButton = (d: Dial) => {
    const label = h('span')
    const button = h('button', { type: 'button', className: 'dial', title: d.name, aria: { expanded: 'false' } }, icon(d.icon), label)
    const slider = h('input', { type: 'range', min: '0', max: '1', step: 'any', style: `width:${TRACK}px`, aria: { label: d.name } })
    let popup: HTMLElement | undefined
    const settle = () => void (slider.value = String(d.toPart(d.get())))
    const refresh = () => {
        label.textContent = d.show(d.get())
        button.setAttribute('aria-label', `${d.name} ${label.textContent}`)
        // Under a finger it stays where the finger is, rather than jump to the exact place of every value
        if (d.toValue(+slider.value) !== d.get()) settle()
        slider.setAttribute('aria-valuetext', label.textContent)
    }
    const pick = (part: number) => {
        const at = Math.min(1, Math.max(0, part))
        slider.value = String(at)
        change(d.toValue(at))
    }
    const change = (v: number) => {
        if (v !== d.get()) d.set(v)
    }
    slider.oninput = () => pick(+slider.value)
    slider.onchange = settle

    let timer: ReturnType<typeof setTimeout> | undefined
    const letGo = () => clearTimeout(timer)
    const stepper = (name: 'minus' | 'plus', way: -1 | 1) => {
        let held = false
        const step = () => {
            change(d.step(d.get(), way))
            settle()
        }
        // A hold has done its steps already. Clicks from the keyboard have no detail
        const b = iconButton(name, `${d.name} ${way < 0 ? '−' : '+'}`, (e) => void ((held && e.detail) || step()))
        b.onpointerdown = (e) => {
            if (e.button) return
            letGo()
            held = false
            b.setPointerCapture(e.pointerId)
            const repeat = () => {
                held = true
                step()
                timer = setTimeout(repeat, REPEAT)
            }
            timer = setTimeout(repeat, HOLD)
        }
        b.onpointerup = b.onpointercancel = b.onlostpointercapture = letGo
        b.oncontextmenu = (e) => e.preventDefault()
        return b
    }

    const outside = (e: Event) => {
        if (!popup?.contains(e.target as Node) && !button.contains(e.target as Node)) close()
    }
    const escape = (e: KeyboardEvent) => {
        if (e.key !== 'Escape') return
        e.preventDefault()
        e.stopPropagation()
        close()
    }
    const open = () => {
        popup = h('div', { className: 'dial-popup' },
            stepper('minus', -1), d.normal === undefined ? slider : marked(slider, d.toPart(d.normal)), stepper('plus', 1),
            d.normal !== undefined && iconButton('refresh', `${t('web_reset')} (${d.show(d.normal)})`, () => (change(d.normal!), settle())))
        document.body.append(popup)
        const [b, p] = [button.getBoundingClientRect(), popup.getBoundingClientRect()]
        popup.style.left = Math.min(innerWidth - p.width - 6, Math.max(6, b.left + b.width / 2 - p.width / 2)) + 'px'
        popup.style.top = b.top - p.height - 8 + 'px'
        button.setAttribute('aria-expanded', 'true')
        button.classList.add('on')
        addEventListener('pointerdown', outside, true)
        addEventListener('keydown', escape, true)
        addEventListener('resize', close)
        refresh()
    }
    const close = () => {
        letGo()
        popup?.remove()
        popup = undefined
        button.setAttribute('aria-expanded', 'false')
        button.classList.remove('on')
        removeEventListener('pointerdown', outside, true)
        removeEventListener('keydown', escape, true)
        removeEventListener('resize', close)
    }

    let press: { id: number; x: number; part: number; wasOpen: boolean; moved: boolean } | undefined
    button.onpointerdown = (e) => {
        if (e.button || press) return
        button.setPointerCapture(e.pointerId)
        press = { id: e.pointerId, x: e.clientX, part: d.toPart(d.get()), wasOpen: !!popup, moved: false }
        if (!popup) open()
    }
    button.onpointermove = (e) => {
        if (e.pointerId !== press?.id) return
        const dx = e.clientX - press.x
        if (!press.moved && Math.abs(dx) < 6) return
        press.moved = true
        pick(press.part + dx / TRACK)
    }
    button.onpointerup = button.onpointercancel = (e) => {
        if (e.pointerId !== press?.id) return
        // After a slide it has done its job, a tap leaves it open or puts it away
        if (press.moved || press.wasOpen) close()
        settle()
        press = undefined
    }
    button.onkeydown = (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        e.stopPropagation()
        if (popup) close()
        else {
            open()
            slider.focus()
        }
    }
    button.oncontextmenu = (e) => e.preventDefault()
    refresh()
    return { el: button, refresh }
}
