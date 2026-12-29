/**
 * Sublayer composition, translated from serializeScore in MMW4A's Score.cpp
 * (MIT, Copyright (c) 2022 Crash5b and MMW4A contributors).
 *
 * composed = parent * multiplicative + additive
 *
 * The engine only knows linear eases, so where the parent and the sublayer ease
 * at the same time (a quadratic) the interval is split into short linear pieces.
 */
export interface Point<T> {
    tick: number
    lane: number
    value: number
    ease: boolean
    /** The editor object behind this point, if there is one. */
    source?: T
}

export interface Baked<T> {
    tick: number
    /** Ordering key among points on the same tick, in MMW4A's editor lanes. */
    order: number
    value: number
    ease: boolean
    source?: T
}

const EPS = 1e-6

/** Index of the last point at or before (or strictly before) a tick. */
const activeAt = (a: Point<unknown>[], tick: number, strict = false) => {
    let i = -1
    while (i + 1 < a.length && (strict ? a[i + 1].tick < tick : a[i + 1].tick <= tick)) i++
    return i
}

const evaluate = (a: Point<unknown>[], tick: number, i: number) => {
    const p = a[i]
    const n = a[i + 1]
    if (!p.ease || !n || n.tick === p.tick || tick <= p.tick) return p.value
    return p.value + ((n.value - p.value) * (tick - p.tick)) / (n.tick - p.tick)
}
export const rightLimit = (a: Point<unknown>[], tick: number) => evaluate(a, tick, Math.max(0, activeAt(a, tick)))
const leftLimit = (a: Point<unknown>[], tick: number) => {
    const i = activeAt(a, tick, true)
    return i < 0 ? rightLimit(a, tick) : evaluate(a, tick, i)
}
const eases = (a: Point<unknown>[], tick: number) => {
    const i = activeAt(a, tick)
    return i >= 0 && a[i].ease && i + 1 < a.length
}

const sorted = <T>(a: Point<T>[]) => [...a].sort((x, y) => x.tick - y.tick || x.lane - y.lane)

const fromZero = <T>(a: Point<T>[], def: number, inherit: boolean) => {
    const s = sorted(a)
    if (!s.length || s[0].tick > 0)
        s.unshift({ tick: 0, lane: 0, value: inherit && s.length ? s[0].value : def, ease: false })
    return s
}

export const compose = <T>(parent: Point<T>[], multiply: Point<T>[], add: Point<T>[], density: number): Baked<T>[] => {
    const p = fromZero(parent, 1, true)
    const m = fromZero(multiply, 1, false)
    const a = fromZero(add, 0, false)
    const own = sorted([...multiply, ...add])
    const ticks = [...new Set([...p, ...m, ...a].map((x) => x.tick))].sort((x, y) => x - y)
    const step = Math.max(1, Math.round(density))
    const out: Baked<T>[] = []

    for (let i = 0; i + 1 < ticks.length; i++) {
        if (!eases(p, ticks[i]) || !eases(m, ticks[i])) continue
        for (let t = ticks[i] + step; t < ticks[i + 1]; t += step)
            out.push({ tick: t, order: 0, value: rightLimit(p, t) * rightLimit(m, t) + rightLimit(a, t), ease: true })
    }

    const anyEase = (t: number) => eases(p, t) || eases(m, t) || eases(a, t)
    ticks.forEach((t, i) => {
        const left = leftLimit(p, t) * leftLimit(m, t) + leftLimit(a, t)
        const right = rightLimit(p, t) * rightLimit(m, t) + rightLimit(a, t)
        // Close the running ease on its own target before jumping
        if (i > 0 && Math.abs(left - right) > EPS && anyEase(ticks[i - 1]))
            out.push({ tick: t, order: -1000, value: left, ease: false })

        const here = own.filter((x) => x.tick === t)
        for (const x of here) out.push({ tick: t, order: x.lane * 2 + 8, value: right, ease: x.ease, source: x.source })
        if (!here.length) out.push({ tick: t, order: 0, value: right, ease: i < ticks.length - 1 && anyEase(t) })
        else if (!here[here.length - 1].ease && anyEase(t)) out.push({ tick: t, order: 1000, value: right, ease: true })
    })
    return out.sort((x, y) => x.tick - y.tick || x.order - y.order)
}
