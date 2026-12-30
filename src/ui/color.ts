import { entry, h } from './dom'

const parse = (v: string) => {
    const s = v.trim().replace(/^#/, '')
    const full = /^[0-9a-f]{3}$/i.test(s) ? [...s].map((c) => c + c).join('') : s
    return /^[0-9a-f]{6}$/i.test(full) ? [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) : undefined
}
const format = (rgb: number[]) => '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('')

/**
 * A color as a labelled row: swatch and hex code, with red, green and blue
 * underneath, always or once the swatch is pressed. The browsers' own pickers differ too
 * much to rely on; some offer nothing but a palette.
 */
export const colorField = (label: string, value: string, set: (v: string) => void, open = false) => {
    let rgb = parse(value) ?? [0, 0, 0]
    const hex = entry({ maxLength: 7, autocapitalize: 'off', aria: { label: `${label} hex` } })
    const swatch = open ? h('span', { className: 'swatch' }) : h('button', { type: 'button', className: 'swatch', aria: { label, expanded: 'false' } })
    const channels = ['R', 'G', 'B'].map((name, i) => {
        const range = h('input', { type: 'range', min: '0', max: '255', step: '1', aria: { label: `${label} ${name}` } })
        const number = entry({ inputMode: 'numeric', maxLength: 3, aria: { label: `${label} ${name}` } })
        const change = (from: HTMLInputElement) => () => {
            if (from.value === '') return
            rgb = rgb.map((v, j) => (j === i ? Math.min(255, Math.max(0, Math.round(+from.value) || 0)) : v))
            show(from)
            set(format(rgb))
        }
        range.oninput = change(range)
        number.oninput = change(number)
        number.onblur = () => show()
        return { range, number, row: h('div', { className: 'channel' }, h('span', {}, name), range, number) }
    })
    /** Leaves the field being typed in alone. */
    const show = (except?: HTMLInputElement) => {
        const code = format(rgb)
        swatch.style.background = code
        if (except !== hex) hex.value = code
        channels.forEach(({ range, number }, i) => {
            if (except !== range) range.value = String(rgb[i])
            if (except !== number) number.value = String(rgb[i])
            const at = (v: number) => format(rgb.map((x, j) => (j === i ? v : x)))
            range.style.background = `linear-gradient(90deg, ${at(0)}, ${at(255)})`
        })
    }
    hex.oninput = () => {
        const next = parse(hex.value)
        if (!next) return
        rgb = next
        show(hex)
        set(format(rgb))
    }
    hex.onblur = () => show()
    const panel = h('div', { className: 'channels', hidden: !open }, ...channels.map((c) => c.row))
    if (!open)
        swatch.onclick = () => {
            panel.hidden = !panel.hidden
            swatch.setAttribute('aria-expanded', String(!panel.hidden))
            // It may open below the edge, where nobody would notice
            if (!panel.hidden) panel.scrollIntoView({ block: 'nearest' })
        }
    show()
    return h('div', { className: 'field color' }, h('span', {}, label), h('div', { className: 'pick' }, swatch, hex), panel)
}
