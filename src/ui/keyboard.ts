/**
 * Keeps the page above the on-screen keyboard. Browsers disagree on what happens when it
 * opens: most leave the page as tall as before and only slide the visible part around. So
 * the app is fitted into the visible part here, through --top and --below in the styles.
 */
const TALL = 90

export const watchKeyboard = () => {
    const vv = window.visualViewport
    if (!vv) return
    const root = document.documentElement
    const isField = (e: Element | null) => !!e?.matches('textarea, input:not([type=checkbox], [type=range], [type=file], [type=color])')
    let frame = 0
    const fit = () => {
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(() => {
            const field = document.activeElement
            const hidden = innerHeight - vv.height
            const open = isField(field) && hidden > TALL && vv.scale < 1.05
            root.classList.toggle('typing', open)
            if (!open) {
                root.style.removeProperty('--top')
                root.style.removeProperty('--below')
                return
            }
            // Whatever the browser scrolled by itself to show the field is undone, or it would count twice
            for (const e of [root, document.body, document.getElementById('app')!]) e.scrollTop = 0
            root.style.setProperty('--top', `${Math.max(0, vv.offsetTop)}px`)
            root.style.setProperty('--below', `${Math.max(0, hidden - vv.offsetTop)}px`)
            show(field!)
        })
    }
    vv.addEventListener('resize', fit)
    vv.addEventListener('scroll', fit)
    addEventListener('focusin', fit)
    addEventListener('focusout', fit)
}

/** Scrolls a field into sight within its own panel only. */
const show = (field: Element) => {
    let box = field.parentElement
    while (box && !(box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement
    if (!box) return
    const [f, b] = [field.getBoundingClientRect(), box.getBoundingClientRect()]
    if (f.top < b.top + 8) box.scrollTop -= b.top + 8 - f.top
    else if (f.bottom > b.bottom - 12) box.scrollTop += f.bottom - b.bottom + 12
}
