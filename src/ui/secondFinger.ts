/**
 * Browsers only make clicks out of the first finger on the screen. This lets buttons
 * work for any further one, so that the song can be started while a modifier is held.
 */
export const allowSecondFinger = (area: HTMLElement) => {
    const pressed = new Map<number, HTMLButtonElement>()
    let done: { button: HTMLButtonElement; time: number } | undefined
    const buttonAt = (t: EventTarget | null) => (t as Element | null)?.closest?.('button') ?? undefined
    area.addEventListener('pointerdown', (e) => {
        const button = buttonAt(e.target)
        if (button && e.pointerType === 'touch' && !e.isPrimary) pressed.set(e.pointerId, button)
    })
    addEventListener('pointercancel', (e) => pressed.delete(e.pointerId))
    addEventListener('pointerup', (e) => {
        const button = pressed.get(e.pointerId)
        pressed.delete(e.pointerId)
        // Like a click, it only counts where the finger went down
        if (!button || button.disabled || buttonAt(document.elementFromPoint(e.clientX, e.clientY)) !== button) return
        button.click()
        done = { button, time: performance.now() }
    })
    // Should a browser send its own click after all, once is enough
    area.addEventListener('click', (e) => {
        if (!e.isTrusted || !done || buttonAt(e.target) !== done.button || performance.now() - done.time > 500) return
        done = undefined
        e.preventDefault()
        e.stopImmediatePropagation()
    }, true)
}
