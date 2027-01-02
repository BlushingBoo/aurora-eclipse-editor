type Child = Node | string | false | null | undefined
type Props<K extends keyof HTMLElementTagNameMap> = Partial<Omit<HTMLElementTagNameMap[K], 'style'>> & {
    style?: string
    data?: Record<string, string>
    aria?: Record<string, string>
}

export const h = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Props<K> = {}, ...children: Child[]) => {
    const el = document.createElement(tag)
    const { style, data, aria, ...rest } = props
    Object.assign(el, rest)
    if (style) el.style.cssText = style
    for (const [k, v] of Object.entries(data ?? {})) el.dataset[k] = v
    for (const [k, v] of Object.entries(aria ?? {})) el.setAttribute('aria-' + k, v)
    el.append(...children.filter((c): c is Node | string => !!c || c === ''))
    return el
}

/** 24-unit stroke icons. */
const ICONS = {
    menu: 'M4 7h16M4 12h16M4 17h16',
    undo: 'M9 6 4 11l5 5M4 11h10a6 6 0 0 1 0 12h-3',
    redo: 'M15 6l5 5-5 5M20 11H10a6 6 0 0 0 0 12h3',
    play: 'M7 4.5v15l12-7.5z',
    pause: 'M8 5v14M16 5v14',
    stop: 'M6 6h12v12H6z',
    layers: 'M12 4 3 9l9 5 9-5zM3 14l9 5 9-5',
    bolt: 'M13 3 5 14h6l-1 7 8-11h-6z',
    grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
    close: 'M6 6l12 12M18 6 6 18',
    plus: 'M12 5v14M5 12h14',
    minus: 'M5 12h14',
    up: 'M6 15l6-6 6 6',
    down: 'M6 9l6 6 6-6',
    eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
    eyeoff: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM4 20 20 4',
    trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
    merge: 'M12 4v14M7 13l5 5 5-5M5 21h14',
    check: 'M5 13l4 4L19 7',
    pin: 'M9 4h6l-1 6 3 3H7l3-3zM12 13v7',
    zoom: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M15.5 15.5 21 21M7.5 10.500h6M10.500 7.500v6',
    speed: 'M5 5l7 7-7 7M13 5l7 7-7 7',
    metronome: 'M9 4h6l4 16H5zM12 15l6-9',
    full: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
    unfull: 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5',
    cog: 'M10.1 5.2L10.4 2.5L13.6 2.5L13.9 5.2L15.5 5.8L17.5 4.2L19.8 6.5L18.2 8.5L18.8 10.1L21.5 10.4L21.5 13.6L18.8 13.9L18.2 15.5L19.8 17.5L17.5 19.8L15.5 18.2L13.9 18.8L13.6 21.5L10.4 21.5L10.1 18.8L8.5 18.2L6.5 19.8L4.2 17.5L5.8 15.5L5.2 13.9L2.5 13.6L2.5 10.4L5.2 10.1L5.8 8.5L4.2 6.5L6.5 4.2L8.5 5.8zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
    lock: 'M5 11h14v9H5zM8 11V8a4 4 0 0 1 8 0v3M12 14.5v2',
    unlock: 'M5 11h14v9H5zM8 11V6a4 4 0 0 1 7.7-1.5M12 14.5v2',
    chat: 'M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-8l-5 4v-4H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM7.5 9h9M7.5 12.5h6',
    send: 'M4 4l17 8-17 8 3-8zM7 12h7',
    crown: 'M4 18h16M4 15 3 6.500l5 4L12 4l4 6.500 5-4L20 15z',
    goto: 'M12 21s-6.500-6.300-6.500-11a6.500 6.500 0 0 1 13 0c0 4.700-6.500 11-6.500 11zM12 7.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5',
    kick: 'M10 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8M3 20c0-4 3-6 7-6 1.500 0 2.800.3 3.900.8M16.500 15.500l5 5M21.500 15.500l-5 5',
    preset: 'M6 4h12v16l-6-4.500L6 20zM12 7v6M9 10h6',
    refresh: 'M20 5v5h-5M20 10a8 8 0 1 0 1 5',
} as const
export type IconName = keyof typeof ICONS

export const icon = (name: IconName) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    s.setAttribute('viewBox', '0 0 24 24')
    s.setAttribute('class', 'icon')
    s.setAttribute('aria-hidden', 'true')
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    p.setAttribute('d', ICONS[name])
    if (name === 'play' || name === 'stop' || name === 'bolt') p.setAttribute('fill', 'currentColor')
    s.append(p)
    return s
}

export const iconButton = (name: IconName, title: string, onclick: (e: MouseEvent) => void, cls = '') =>
    h('button', { type: 'button', className: 'icon-btn ' + cls, title, aria: { label: title }, onclick }, icon(name))

export const button = (label: string, onclick: () => void, cls = '') => h('button', { type: 'button', className: 'btn ' + cls, onclick }, label)

let toastTimer = 0
export const toast = (text: string, bad = false) => {
    document.querySelector('.toast')?.remove()
    const el = h('div', { className: 'toast' + (bad ? ' bad' : ''), role: 'status' }, text)
    document.body.append(el)
    clearTimeout(toastTimer)
    toastTimer = window.setTimeout(() => el.remove(), bad ? 6000 : 2400)
}

/** A small question in the middle of the screen. */
export const ask = (text: string, yes: string, no: string, ...more: Node[]) =>
    new Promise<boolean>((resolve) => {
        const close = (v: boolean) => {
            d.close()
            d.remove()
            resolve(v)
        }
        const d = h('dialog', { className: 'ask', oncancel: () => close(false) }, h('p', {}, text), ...more, h('div', { className: 'row end' }, button(no, () => close(false)), button(yes, () => close(true), 'primary')))
        document.body.append(d)
        d.showModal()
    })

/** Asks for a line of text. Gives nothing if it was left without an answer. */
export const askText = (question: string, placeholder: string, yes: string, no: string) =>
    new Promise<string>((resolve) => {
        const close = (v: string) => {
            d.close()
            d.remove()
            resolve(v)
        }
        const i = entry({ placeholder, aria: { label: question } })
        i.addEventListener('keydown', (e) => {
            if (!e.isComposing && e.key === 'Enter') close(i.value)
        })
        const d = h('dialog', { className: 'ask', oncancel: () => close('') }, h('p', {}, question), i, h('div', { className: 'row end' }, button(no, () => close('')), button(yes, () => close(i.value), 'primary')))
        document.body.append(d)
        d.showModal()
        i.focus()
    })

type FieldProps = Partial<HTMLInputElement> & { aria?: Record<string, string> }
/**
 * A one-line text field. It poses as a search field because Chrome on Android puts its
 * bar for passwords, cards and addresses above the keyboard for any other kind.
 */
export const textField = (props: FieldProps = {}) =>
    h('input', { type: 'search', autocomplete: 'off', spellcheck: false, enterKeyHint: 'done', role: 'textbox', ...props } as object)

/** A text field that is done with Enter and goes back to what it was with Escape. */
export const entry = (props: FieldProps = {}) => {
    const i = textField(props)
    let before = i.value
    i.addEventListener('focus', () => (before = i.value))
    // Not as an onkeydown that hands back a value: false would swallow the key
    i.addEventListener('keydown', (e) => {
        if (e.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return
        if (e.key === 'Escape') {
            e.preventDefault()
            i.value = before
            i.dispatchEvent(new Event('input'))
        }
        i.blur()
    })
    return i
}

/** A dropdown that takes up only a short text while closed. Its list still shows the full ones. */
export const compact = (select: HTMLSelectElement, short: () => string) => {
    const face = h('span', {}, short())
    select.addEventListener('change', () => (face.textContent = short()))
    return h('div', { className: 'compact' }, face, select)
}

export const pickFile = (accept: string) =>
    new Promise<File | undefined>((resolve) => {
        const i = h('input', { type: 'file', accept })
        i.onchange = () => resolve(i.files?.[0])
        i.oncancel = () => resolve(undefined)
        i.click()
    })
