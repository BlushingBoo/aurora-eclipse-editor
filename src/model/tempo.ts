import { Bpm, ofKind, Score, TICKS_PER_BEAT, TimeSig } from './types'

/** Tempo and measure lookups for one score. */
export class Timing {
    readonly bpms: Bpm[]
    readonly sigs: TimeSig[]
    private readonly bpmSec: number[] = []
    private readonly sigTick: number[] = []

    constructor(score: Score) {
        this.bpms = ofKind(score, 'bpm').sort((a, b) => a.tick - b.tick)
        if (!this.bpms.length) this.bpms = [{ id: 0, kind: 'bpm', tick: 0, lane: 0, bpm: 160 }]
        this.sigs = ofKind(score, 'sig').sort((a, b) => a.measure - b.measure)
        if (!this.sigs.length || this.sigs[0].measure > 0)
            this.sigs.unshift({ id: 0, kind: 'sig', tick: 0, lane: 0, measure: 0, num: 4, den: 4 })

        let sec = 0
        this.bpms.forEach((b, i) => {
            if (i) sec += this.span(b.tick - this.bpms[i - 1].tick, this.bpms[i - 1].bpm)
            else sec = this.span(b.tick, b.bpm)
            this.bpmSec.push(sec)
        })
        let tick = 0
        this.sigs.forEach((s, i) => {
            if (i) tick += (s.measure - this.sigs[i - 1].measure) * measureTicks(this.sigs[i - 1])
            this.sigTick.push(tick)
        })
    }

    private span(ticks: number, bpm: number) {
        return (ticks * 60) / bpm / TICKS_PER_BEAT
    }

    bpmAt(tick: number) {
        return this.bpms[lastIndex(this.bpms, (b) => b.tick <= tick)]
    }

    toSec(tick: number) {
        const i = lastIndex(this.bpms, (b) => b.tick <= tick)
        return this.bpmSec[i] + this.span(tick - this.bpms[i].tick, this.bpms[i].bpm)
    }

    /** Fractional tick. */
    toTick(sec: number) {
        const i = lastIndex(this.bpmSec, (s) => s <= sec)
        return this.bpms[i].tick + ((sec - this.bpmSec[i]) * this.bpms[i].bpm * TICKS_PER_BEAT) / 60
    }

    private sigIndexAt(tick: number) {
        return lastIndex(this.sigTick, (t) => t <= tick)
    }

    sigAt(tick: number) {
        return this.sigs[this.sigIndexAt(tick)]
    }

    measureAt(tick: number) {
        const i = this.sigIndexAt(tick)
        return this.sigs[i].measure + Math.floor((tick - this.sigTick[i]) / measureTicks(this.sigs[i]))
    }

    measureToTick(measure: number) {
        const i = lastIndex(this.sigs, (s) => s.measure <= measure)
        return this.sigTick[i] + (measure - this.sigs[i].measure) * measureTicks(this.sigs[i])
    }

    /** Snaps to the 1/division grid, counted from the start of the measure. */
    snap(tick: number, division: number, mode: 'round' | 'floor' | 'ceil' = 'round') {
        if (tick <= 0) return 0
        const start = this.measureToTick(this.measureAt(tick))
        const end = this.measureToTick(this.measureAt(tick) + 1)
        const step = gridStep(division)
        return Math.min(end, Math.round(start + Math[mode]((tick - start) / step + (mode === 'ceil' ? -1e-6 : mode === 'floor' ? 1e-6 : 0)) * step))
    }
}

export const gridStep = (division: number) => (TICKS_PER_BEAT * 4) / division
export const measureTicks = (s: { num: number; den: number }) => (s.num / s.den) * 4 * TICKS_PER_BEAT

/** Index of the last element that satisfies a monotonic test, or 0. */
const lastIndex = <T>(a: T[], test: (v: T) => boolean) => {
    let lo = 0
    let hi = a.length - 1
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (test(a[mid])) lo = mid
        else hi = mid - 1
    }
    return lo
}
