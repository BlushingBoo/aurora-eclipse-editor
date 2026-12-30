/** What the canvases need to know about a mouse, pen or finger. Pointer events fit as they are. */
export type Press = Pick<PointerEvent, 'pointerId' | 'pointerType' | 'clientX' | 'clientY' | 'button' | 'ctrlKey' | 'metaKey' | 'altKey'>

interface Handlers {
    down(e: Press): void
    move(e: Press): void
    up(e: Press, cancelled: boolean): void
}

/**
 * Follows everything that presses on a canvas. Fingers are read from touch events:
 * Firefox leaves most of them out of its pointer events once there are two (bug 1729465),
 * and may take a pinch for itself. Mice and pens come as pointer events.
 */
export const watchPresses = (c: HTMLElement, on: Handlers) => {
    const touches = 'ontouchstart' in window
    const mine = (e: PointerEvent) => !(touches && e.pointerType === 'touch')
    c.addEventListener('pointerdown', (e) => {
        if (!mine(e)) return
        // The wheel button would scroll the page
        if (e.button === 1) e.preventDefault()
        c.setPointerCapture(e.pointerId)
        on.down(e)
    })
    c.addEventListener('pointermove', (e) => mine(e) && on.move(e))
    c.addEventListener('pointerup', (e) => mine(e) && on.up(e, false))
    c.addEventListener('pointercancel', (e) => mine(e) && on.up(e, true))

    const down = new Set<number>()
    const each = (e: TouchEvent, fn: (p: Press) => void) => {
        // Keeps the browser's own zoom, magnifier and callout away
        if (e.cancelable) e.preventDefault()
        for (const t of e.changedTouches)
            fn({
                // Clear of the ids that mice use
                pointerId: 1000 + t.identifier, pointerType: 'touch', clientX: t.clientX, clientY: t.clientY, button: 0,
                ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey,
            })
    }
    const end = (cancelled: boolean) => (e: TouchEvent) => each(e, (p) => down.delete(p.pointerId) && on.up(p, cancelled))
    const options = { passive: false }
    c.addEventListener('touchstart', (e) => {
        if (!touches) return e.preventDefault()
        // A finger whose end got lost would turn every later tap into a gesture of two
        const here = new Set([...e.targetTouches].map((t) => 1000 + t.identifier))
        for (const id of [...down]) if (!here.has(id) && down.delete(id)) on.up({ pointerId: id, pointerType: 'touch', clientX: 0, clientY: 0, button: 0, ctrlKey: false, metaKey: false, altKey: false }, true)
        each(e, (p) => {
            down.add(p.pointerId)
            on.down(p)
        })
    }, options)
    c.addEventListener('touchmove', (e) => each(e, (p) => down.has(p.pointerId) && on.move(p)), options)
    c.addEventListener('touchend', end(false), options)
    c.addEventListener('touchcancel', end(true), options)
}
