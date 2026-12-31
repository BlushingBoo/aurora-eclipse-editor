/** Seconds between two clicks. Longer than any delay that can be set, so there is no doubt which click a tap belongs to. */
export const PERIOD = 0.9
export const [LEAST, MOST] = [-0.2, 0.6]

/** What taps say about the delay in ms, from how late each came after a click left the editor. Undefined if they are all over the place. */
export const delayFromTaps = (late: number[]) => {
    const folded = late.map((s) => ((((s - LEAST) % PERIOD) + PERIOD) % PERIOD) + LEAST).sort((a, b) => a - b)
    const n = folded.length
    if (!n || folded[Math.floor(n * 0.75)] - folded[Math.floor(n * 0.25)] > 0.09) return
    const middle = (folded[(n - 1) >> 1] + folded[n >> 1]) / 2
    return Math.round(Math.min(MOST, Math.max(LEAST, middle)) * 100) * 10
}
