/**
 * The timing of a chart while it is being adjusted against the song.
 *
 * What each edit keeps fixed follows Next SEKAI Editor's Timing Editor
 * (src/editor/timing/core/draft.ts, MIT, see THIRD_PARTY.md). The model differs:
 * here tempo changes never restart a bar, as in MMW4A, and time signatures sit
 * on measures of their own.
 *
 * Beats are quarter notes from the start of the chart. Times are seconds into the song.
 */
import type { Draft as ScoreDraft } from '../editor/draft'
import { DEFAULT_LANE, NewObj, Obj, ofKind, Score } from '../model/types'

export interface Section {
    id: number
    beat: number
    bpm: number
}
export interface Sig {
    id: number
    measure: number
    num: number
    den: number
}
export interface TimingDraft {
    /** Song time of beat 0. Negative when the chart starts before the song. */
    offset: number
    /** By beat. The first is at beat 0. */
    sections: Section[]
    /** By measure. The first is at measure 0. */
    sigs: Sig[]
}
export interface Line {
    time: number
    beat: number
    measure: number
    kind: 'bar' | 'beat' | 'sub'
}

export const MIN_BPM = 10
export const MAX_BPM = 10000
const GAP_BEATS = 1 / 48
const GAP_SEC = 0.001
const EPS = 1e-9

let fresh = 0
/** Ids of what the chart does not have yet are negative. */
const newId = () => --fresh

// ---- lookups ----------------------------------------------------------------

export const times = (d: TimingDraft) => {
    const out = [d.offset]
    for (let i = 1; i < d.sections.length; i++) {
        const p = d.sections[i - 1]
        out.push(out[i - 1] + ((d.sections[i].beat - p.beat) * 60) / p.bpm)
    }
    return out
}
const last = <T>(a: readonly T[], test: (v: T, i: number) => boolean) => {
    let found = 0
    for (let i = 1; i < a.length && test(a[i], i); i++) found = i
    return found
}
export const sectionAtBeat = (d: TimingDraft, beat: number) => last(d.sections, (s) => s.beat <= beat + EPS)
export const sectionAt = (d: TimingDraft, sec: number, at = times(d)) => last(at, (t) => t <= sec + EPS)
export const toTime = (d: TimingDraft, beat: number, at = times(d)) => {
    const i = sectionAtBeat(d, beat)
    return at[i] + ((beat - d.sections[i].beat) * 60) / d.sections[i].bpm
}
export const toBeat = (d: TimingDraft, sec: number, at = times(d)) => {
    const i = sectionAt(d, sec, at)
    return d.sections[i].beat + ((sec - at[i]) * d.sections[i].bpm) / 60
}
const barBeats = (s: { num: number; den: number }) => (s.num / s.den) * 4
/** Beat at which each time signature starts. */
const sigBeats = (d: TimingDraft) => {
    const out = [0]
    for (let i = 1; i < d.sigs.length; i++) out.push(out[i - 1] + (d.sigs[i].measure - d.sigs[i - 1].measure) * barBeats(d.sigs[i - 1]))
    return out
}
export const barAt = (d: TimingDraft, beat: number) => {
    const starts = sigBeats(d)
    const i = last(starts, (b) => b <= beat + EPS)
    const sig = d.sigs[i]
    const n = Math.max(0, Math.floor((beat - starts[i]) / barBeats(sig) + EPS))
    const start = starts[i] + n * barBeats(sig)
    return { sig, measure: sig.measure + n, start, end: start + barBeats(sig) }
}
/** Lines of the grid between two times, with `division` parts to a quarter note. */
export const lines = (d: TimingDraft, from: number, to: number, division = 1, only?: 'bar'): Line[] => {
    const at = times(d)
    const out: Line[] = []
    let beat = Math.max(0, toBeat(d, from, at))
    let bar = barAt(d, beat)
    const end = toBeat(d, to, at)
    while (bar.start <= end + EPS && out.length < 20000) {
        const unit = 4 / bar.sig.den
        const spots = new Map<number, Line['kind']>()
        if (only !== 'bar') {
            for (let b = 0; b < bar.end - bar.start - EPS; b += 1 / division) spots.set(+b.toFixed(9), 'sub')
            for (let b = 0; b < bar.end - bar.start - EPS; b += unit) spots.set(+b.toFixed(9), 'beat')
        }
        spots.set(0, 'bar')
        for (const [b, kind] of [...spots].sort((x, y) => x[0] - y[0])) {
            const time = toTime(d, bar.start + b, at)
            if (time >= from - EPS && time < to - EPS) out.push({ time, beat: bar.start + b, measure: bar.measure, kind })
        }
        beat = bar.end
        bar = barAt(d, beat)
    }
    return out
}
/** Nearest grid point, counted from the bar line like the timeline does. */
export const snapBeat = (d: TimingDraft, beat: number, division: number) => {
    if (beat <= 0) return 0
    const { start, end } = barAt(d, beat)
    return Math.min(end, start + Math.round((beat - start) * division) / division)
}

// ---- edits ------------------------------------------------------------------

/**
 * Each returns a new draft, or nothing when there is no room or the tempo would
 * leave its limits. With `hold`, later sections keep their place in the song and
 * their beats change; without it they keep their beats and move in time.
 */
type Result = TimingDraft | undefined

const validBpm = (v: number) => Number.isFinite(v) && v >= MIN_BPM && v <= MAX_BPM
const valid = (d: TimingDraft) =>
    d.sections.every((s, i) => {
        if (!validBpm(s.bpm)) return false
        const p = d.sections[i - 1]
        return !p || (s.beat - p.beat >= GAP_BEATS - EPS && ((s.beat - p.beat) * 60) / p.bpm >= GAP_SEC - EPS)
    })
const tidy = (beat: number) => +beat.toFixed(9)

/** Time signatures follow the section they stand in when its beats move. */
const carry = (old: TimingDraft, sections: Section[], offset = old.offset): Result => {
    const next: TimingDraft = { offset, sections, sigs: old.sigs }
    if (!valid(next)) return
    const starts = sigBeats(old)
    let moved = false
    const wanted = old.sigs.map((_, i) => {
        const s = old.sections[sectionAtBeat(old, starts[i])]
        const now = sections.find((x) => x.id === s.id)
        const beat = starts[i] + (now ? now.beat - s.beat : 0)
        if (Math.abs(beat - starts[i]) > 1e-6) moved = true
        return beat
    })
    return moved ? { ...next, sigs: placeSigs(old.sigs, wanted) } : next
}
const placeSigs = (sigs: Sig[], beats: number[]) => {
    const out = [sigs[0]]
    let at = 0
    for (let i = 1; i < sigs.length; i++) {
        const prev = out[out.length - 1]
        const bars = Math.round((beats[i] - at) / barBeats(prev))
        if (bars < 1) {
            // No bar left for the one before
            if (out.length > 1) out[out.length - 1] = { ...sigs[i], measure: prev.measure }
            continue
        }
        at += bars * barBeats(prev)
        out.push({ ...sigs[i], measure: prev.measure + bars })
    }
    return out
}
const shifted = (d: TimingDraft, after: number, delta: number) => d.sections.map((s, i) => (i > after && delta ? { ...s, beat: tidy(s.beat + delta) } : s))

export const setBpm = (d: TimingDraft, i: number, bpm: number, hold: boolean): Result => {
    const [s, next] = [d.sections[i], d.sections[i + 1]]
    if (!s || !validBpm(bpm)) return
    const delta = hold && next ? (next.beat - s.beat) * (bpm / s.bpm - 1) : 0
    const sections = shifted(d, i, delta)
    sections[i] = { ...s, bpm }
    return carry(d, sections)
}
/** Moves a section in the song. The first one moves the whole chart; for others the tempo before changes. */
export const setTime = (d: TimingDraft, i: number, time: number, hold: boolean): Result => {
    if (!Number.isFinite(time)) return
    if (!i) return { ...d, offset: time }
    const at = times(d)
    const [p, s, n] = [d.sections[i - 1], d.sections[i], d.sections[i + 1]]
    if (!s || time - at[i - 1] < GAP_SEC || (hold && n && at[i + 1] - time < GAP_SEC)) return
    const sections = d.sections.slice()
    sections[i - 1] = { ...p, bpm: (60 * (s.beat - p.beat)) / (time - at[i - 1]) }
    if (hold && n) sections[i] = { ...s, bpm: (60 * (n.beat - s.beat)) / (at[i + 1] - time) }
    return carry(d, sections)
}
/** Moves a tempo change along the grid, with the tempo on both sides as it was. */
export const setBeat = (d: TimingDraft, i: number, beat: number, hold: boolean): Result => {
    const [p, s, n] = [d.sections[i - 1], d.sections[i], d.sections[i + 1]]
    if (!p || !s || beat <= p.beat) return
    const delta = hold && n ? ((beat - s.beat) * (p.bpm - s.bpm)) / p.bpm : 0
    const sections = shifted(d, i, delta)
    sections[i] = { ...s, beat: tidy(beat) }
    return carry(d, sections)
}
/** Stretches a section until one of its bar lines lands on a time. */
export const dragBar = (d: TimingDraft, i: number, beat: number, time: number, hold: boolean): Result => {
    const start = times(d)[i]
    return time - start < GAP_SEC ? undefined : setBpm(d, i, (60 * (beat - d.sections[i].beat)) / (time - start), hold)
}
/** Moves the section so that its nearest bar line lands on a time. */
export const barHere = (d: TimingDraft, time: number, hold: boolean): Result => {
    const i = sectionAt(d, time)
    const beat = toBeat(d, time)
    const bar = barAt(d, Math.max(0, beat))
    const near = beat - bar.start > bar.end - beat ? bar.end : bar.start
    return setTime(d, i, times(d)[i] + time - toTime(d, near), hold)
}
export const addSection = (d: TimingDraft, beat: number): Result => {
    const i = sectionAtBeat(d, beat)
    if (d.sections.some((s) => Math.abs(s.beat - beat) < GAP_BEATS) || beat < 0) return
    const sections = d.sections.slice()
    sections.splice(i + 1, 0, { id: newId(), beat: tidy(beat), bpm: d.sections[i].bpm })
    const next = { ...d, sections }
    return valid(next) ? next : undefined
}
export const removeSection = (d: TimingDraft, i: number, hold: boolean): Result => {
    const [p, s, n] = [d.sections[i - 1], d.sections[i], d.sections[i + 1]]
    if (!p || !s) return
    const sections = shifted(d, i, hold && n ? (n.beat - s.beat) * (p.bpm / s.bpm - 1) : 0)
    sections.splice(i, 1)
    return carry(d, sections)
}
/** Whether a section starts a bar, which a time signature needs. */
export const startsBar = (d: TimingDraft, i: number) => {
    const { beat } = d.sections[i]
    return Math.abs(barAt(d, beat).start - beat) < 1e-6
}
export const setMeter = (d: TimingDraft, i: number, num: number, den: number): Result => {
    if (!startsBar(d, i) || !(num >= 1 && num <= 64) || ![1, 2, 4, 8, 16, 32].includes(den)) return
    const { measure, sig } = barAt(d, d.sections[i].beat)
    const beats = sigBeats(d)
    const rest = d.sigs.map((s, j) => ({ s, beat: beats[j] }))
    const mine = rest.findIndex((r) => r.s.measure === measure)
    const next = { ...(mine < 0 ? { id: newId() } : sig), measure, num: Math.round(num), den }
    if (mine < 0) rest.push({ s: next, beat: d.sections[i].beat })
    else rest[mine].s = next
    rest.sort((a, b) => a.beat - b.beat)
    // One that changes nothing is not needed
    const kept = rest.filter((r, j) => !j || r.s.num !== rest[j - 1].s.num || r.s.den !== rest[j - 1].s.den)
    return { ...d, sigs: placeSigs(kept.map((r) => r.s), kept.map((r) => r.beat)) }
}

// ---- to and from the chart ----------------------------------------------------

export const fromScore = (score: Score): TimingDraft => {
    const bpms = ofKind(score, 'bpm').sort((a, b) => a.tick - b.tick)
    const sections = bpms.filter((b, i) => bpms[i + 1]?.tick !== b.tick).map((b) => ({ id: b.id, beat: b.tick / 480, bpm: b.bpm }))
    if (!sections.length) sections.push({ id: newId(), beat: 0, bpm: 160 })
    // Whatever comes first also counts for the beats before it
    if (sections[0].beat > 0) sections.unshift({ id: newId(), beat: 0, bpm: sections[0].bpm })
    const sigs: Sig[] = ofKind(score, 'sig').sort((a, b) => a.measure - b.measure).map(({ id, measure, num, den }) => ({ id, measure, num, den }))
    if (sigs[0]?.measure !== 0) sigs.unshift({ id: newId(), measure: 0, num: 4, den: 4 })
    return { offset: -score.musicOffset / 1000 || 0, sections, sigs }
}
/** Charts store whole ticks. Rounding never adds up: each change is placed anew from its time. */
export const toTicks = (d: TimingDraft) => {
    const at = times(d)
    const out = [0]
    let time = d.offset
    for (let i = 1; i < d.sections.length; i++) {
        const { bpm } = d.sections[i - 1]
        const step = Math.max(1, Math.round((at[i] - time) * bpm * 8))
        out.push(out[i - 1] + step)
        time += step / bpm / 8
    }
    return out
}
export const sameTiming = (a: TimingDraft, b: TimingDraft) =>
    Math.abs(a.offset - b.offset) < 1e-7 && a.sections.length === b.sections.length && a.sigs.length === b.sigs.length &&
    a.sections.every((s, i) => s.beat === b.sections[i].beat && s.bpm === b.sections[i].bpm) &&
    a.sigs.every((s, i) => s.measure === b.sigs[i].measure && s.num === b.sigs[i].num && s.den === b.sigs[i].den)

/** Writes the timing into a chart. Everything else stays on its beat. */
export const applyTiming = (d: TimingDraft, to: ScoreDraft) => {
    to.musicOffset = +(-d.offset * 1000).toFixed(3) || 0
    const ticks = toTicks(d)
    const sync = <K extends 'bpm' | 'sig'>(kind: K, want: { id: number; value: Record<string, number> }[]) => {
        const keep = new Set(want.map((w) => w.id))
        for (const o of [...to.objs.values()]) if (o.kind === kind && !keep.has(o.id)) to.objs.delete(o.id)
        for (const { id, value } of want) {
            const o = to.objs.get(id)
            if (!o) to.add({ kind, tick: 0, lane: DEFAULT_LANE[kind], ...value } as unknown as NewObj)
            else if (Object.entries(value).some(([k, v]) => o[k as keyof Obj] !== v)) to.patch<Obj>(o, value as Partial<Obj>)
        }
    }
    sync('bpm', d.sections.map((s, i) => ({ id: s.id, value: { tick: ticks[i], bpm: +s.bpm.toFixed(6) } })))
    sync('sig', d.sigs.map(({ id, measure, num, den }) => ({ id, value: { measure, num, den } })))
}
/** How far objects of the chart would move in the song, in seconds, and how many. */
export const drift = (score: Score, was: TimingDraft, now: TimingDraft) => {
    const [a, b] = [times(was), times(now)]
    let count = 0
    let most = 0
    for (const o of score.objs.values()) {
        if (o.kind !== 'note') continue
        const by = Math.abs(toTime(was, o.tick / 480, a) - toTime(now, o.tick / 480, b))
        if (by < 0.0005) continue
        count++
        most = Math.max(most, by)
    }
    return { count, most }
}

// ---- tapping ------------------------------------------------------------------

/** Tempo of a run of taps. Tolerates skipped beats and the odd miss. */
export const tapTempo = (taps: number[]) => {
    if (taps.length < 3) return
    const gaps = taps.slice(1).map((t, i) => t - taps[i]).sort((a, b) => a - b)
    const guess = gaps[gaps.length >> 1]
    if (!(guess > 0.02)) return
    let index = 0
    const pts = taps.map((t, i) => {
        if (i) index += Math.max(1, Math.round((t - taps[i - 1]) / guess))
        return [index, t]
    })
    let use = pts
    let slope = guess
    for (let round = 0; round < 2; round++) {
        const mx = use.reduce((s, p) => s + p[0], 0) / use.length
        const my = use.reduce((s, p) => s + p[1], 0) / use.length
        slope = use.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0) / use.reduce((s, p) => s + (p[0] - mx) ** 2, 0)
        const near = pts.filter((p) => Math.abs(p[1] - my - (p[0] - mx) * slope) < guess * 0.2)
        if (near.length >= 3) use = near
    }
    const bpm = 60 / slope
    return taps.length < 12 ? Math.round(bpm) : Math.round(bpm * 10) / 10
}

// ---- detected tempos ------------------------------------------------------------

/** Starts a bar on a beat. The bar it interrupts gets a time signature that is as long as what is left of it. */
const startBar = (d: TimingDraft, beat: number, meter: number): TimingDraft => {
    const bar = barAt(d, beat)
    const rest = beat - bar.start
    const at = sigBeats(d)
    const list = d.sigs.map((s, i) => ({ s, beat: at[i] })).filter((x) => x.beat < bar.start + (rest < EPS ? -EPS : EPS))
    const put = (beat: number, beats: number) => {
        const was = list[list.length - 1]
        if (was && Math.abs(barBeats(was.s) - beats) < EPS) return
        const next = { s: { id: newId(), measure: 0, num: Math.round(beats), den: 4 }, beat }
        if (was && Math.abs(was.beat - beat) < EPS) list[list.length - 1] = { ...next, s: { ...next.s, id: was.s.id, measure: was.s.measure } }
        else list.push(next)
    }
    if (rest >= 1 - EPS) put(bar.start, rest)
    put(beat, meter)
    return { ...d, sigs: placeSigs(list.map((x) => x.s), list.map((x) => x.beat)) }
}
/** Lays detected tempos out from beat 0. Each of them starts a bar. */
export const fromParts = (d: TimingDraft, parts: { time: number; bpm: number; meter: number }[]): Result => {
    const [first] = parts
    if (!first) return
    const sig = d.sigs[0]
    let next: TimingDraft = {
        offset: first.time,
        sections: [{ ...d.sections[0], beat: 0, bpm: first.bpm }],
        sigs: [Math.abs(barBeats(sig) - first.meter) < EPS ? sig : { ...sig, num: Math.max(1, Math.round(first.meter)), den: 4 }],
    }
    for (const { bpm, time, meter } of parts.slice(1)) {
        const beat = Math.round(toBeat(next, time))
        const sections = next.sections.slice()
        const before = sections[sections.length - 1]
        if (beat <= before.beat) continue
        // A break off the beat is made up for in the last beat before it
        const from = toTime(next, beat - 1)
        const off = Math.abs(toTime(next, beat) - time) > 0.004
        if (off && beat - 1 > before.beat) sections.push({ id: newId(), beat: beat - 1, bpm: 60 / (time - from) })
        else if (off) sections[sections.length - 1] = { ...before, bpm: 60 / (time - from) }
        if (off || bpm !== before.bpm) sections.push({ id: newId(), beat, bpm })
        const tried = { ...next, sections }
        if (valid(tried)) next = startBar(tried, beat, Math.max(1, Math.round(meter)))
    }
    return valid(next) ? next : undefined
}
