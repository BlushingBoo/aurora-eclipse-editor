import { t } from '../i18n'
import { settings } from '../store/settings'
import { h, iconButton } from './dom'

const [MIN, MAX] = [0.25, 8]
const TRACK = 170
const RANGE = Math.log(MAX / MIN)
const toZoom = (p: number) => {
    const zoom = MIN * Math.exp(Math.min(1, Math.max(0, p)) * RANGE)
    // Easy to get back to
    return Math.abs(Math.log(zoom)) < 0.05 ? 1 : zoom
}
const toPart = (zoom: number) => Math.log(zoom / MIN) / RANGE

/**
 * Shows the zoom and changes it: press and slide sideways, or tap for a slider that
 * stays until something else is tapped.
 */
export const zoomButton = (set: (zoom: number) => void) => {
    const label = h('span')
    const button = h('button', { type: 'button', className: 'zoom', title: t('zoom'), aria: { expanded: 'false' } }, label)
    const slider = h('input', { type: 'range', min: '0', max: '1', step: 'any', style: `width:${TRACK}px`, aria: { label: t('zoom') } })
    let popup: HTMLElement | undefined
    const refresh = () => {
        label.textContent = Math.round(settings.zoom * 100) + '%'
        button.setAttribute('aria-label', `${t('zoom')} ${label.textContent}`)
        slider.value = String(toPart(settings.zoom))
    }
    slider.oninput = () => set(toZoom(+slider.value))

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
        popup = h('div', { className: 'zoom-popup' },
            iconButton('minus', t('zoom') + ' −', () => set(settings.zoom / 1.1)), slider,
            iconButton('plus', t('zoom') + ' +', () => set(settings.zoom * 1.1)))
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
        press = { id: e.pointerId, x: e.clientX, part: toPart(settings.zoom), wasOpen: !!popup, moved: false }
        if (!popup) open()
    }
    button.onpointermove = (e) => {
        if (e.pointerId !== press?.id) return
        const dx = e.clientX - press.x
        if (!press.moved && Math.abs(dx) < 6) return
        press.moved = true
        set(toZoom(press.part + dx / TRACK))
    }
    button.onpointerup = button.onpointercancel = (e) => {
        if (e.pointerId !== press?.id) return
        // After a slide it has done its job, a tap leaves it open or puts it away
        if (press.moved || press.wasOpen) close()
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
