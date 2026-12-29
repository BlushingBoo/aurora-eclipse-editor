/** Sound analysis for the audio editor. Pure functions, so that tests can run them without a worker. */

export const BANDS = 96
export const COLS_PER_SEC = 100
export const ENV_PER_SEC = 200
/** The onset curve peaks a little before the hit itself, because its window hears the hit early. */
export const ENV_LEAD = 0.0017

const fft = (n: number) => {
    const cos = new Float64Array(n / 2)
    const sin = new Float64Array(n / 2)
    for (let i = 0; i < n / 2; i++) {
        cos[i] = Math.cos((2 * Math.PI * i) / n)
        sin[i] = Math.sin((2 * Math.PI * i) / n)
    }
    const swap = new Uint32Array(n)
    for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1
        for (; j & bit; bit >>= 1) j ^= bit
        j ^= bit
        swap[i] = j
    }
    const re = new Float64Array(n)
    const im = new Float64Array(n)
    const window = Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n))
    const mag = new Float32Array(n / 2)
    /** Magnitudes around a sample, scaled so that a full sine reads about 1. */
    return (pcm: Float32Array, center: number) => {
        const start = Math.round(center) - n / 2
        for (let i = 0; i < n; i++) {
            re[swap[i]] = (pcm[start + i] ?? 0) * window[i]
            im[i] = 0
        }
        for (let size = 2; size <= n; size *= 2) {
            const half = size / 2
            const step = n / size
            for (let i = 0; i < n; i += size)
                for (let j = 0, k = 0; j < half; j++, k += step) {
                    const [a, b] = [i + j, i + j + half]
                    const tr = re[b] * cos[k] + im[b] * sin[k]
                    const ti = im[b] * cos[k] - re[b] * sin[k]
                    re[b] = re[a] - tr
                    im[b] = im[a] - ti
                    re[a] += tr
                    im[a] += ti
                }
        }
        for (let i = 0; i < n / 2; i++) mag[i] = (Math.hypot(re[i], im[i]) * 4) / n
        return mag
    }
}
const edges = (count: number, low: number, high: number, binHz: number) =>
    Array.from({ length: count + 1 }, (_, i) => (low * (high / low) ** (i / count)) / binHz)

/** Loudness by pitch, 100 columns a second, low notes first. */
export const spectrogram = (pcm: Float32Array, rate: number, onPart: (from: number, data: Uint8Array) => void) => {
    const n = 2048
    const run = fft(n)
    const e = edges(BANDS, 45, Math.min(16000, rate / 2 - 100), rate / n)
    const cols = Math.ceil((pcm.length / rate) * COLS_PER_SEC)
    const size = 400
    for (let from = 0; from < cols; from += size) {
        const count = Math.min(size, cols - from)
        const data = new Uint8Array(count * BANDS)
        for (let c = 0; c < count; c++) {
            const mag = run(pcm, ((from + c) * rate) / COLS_PER_SEC)
            for (let b = 0; b < BANDS; b++) {
                const mid = (e[b] + e[b + 1]) / 2
                const k = Math.floor(mid)
                let v = mag[k] + (mag[k + 1] - mag[k]) * (mid - k)
                for (let j = Math.ceil(e[b]); j < e[b + 1]; j++) if (mag[j] > v) v = mag[j]
                // High notes carry less energy, so they are lifted to stay visible
                data[c * BANDS + b] = Math.max(0, Math.min(255, (20 * Math.log10(v + 1e-7) + 66 + b * 0.22) * 3.6))
            }
        }
        onPart(from, data)
    }
}

export interface Onsets {
    /** Strength of new sounds, 200 values a second. */
    all: Float32Array
    /** The same for drums and bass only. */
    low: Float32Array
    /** Times of clear hits, in seconds. */
    hits: Float32Array
}
export const onsets = (pcm: Float32Array, rate: number): Onsets => {
    const n = 1024
    const run = fft(n)
    const count = 26
    const e = edges(count, 40, Math.min(15000, rate / 2 - 100), rate / n)
    const frames = Math.ceil((pcm.length / rate) * ENV_PER_SEC)
    const levels = [new Float32Array(count), new Float32Array(count), new Float32Array(count)]
    const all = new Float32Array(frames)
    const low = new Float32Array(frames)
    for (let f = 0; f < frames; f++) {
        const mag = run(pcm, (f * rate) / ENV_PER_SEC)
        const now = levels[f % 3]
        const before = levels[(f + 1) % 3]
        let sum = 0
        for (let b = 0; b < count; b++) {
            let v = 0
            const to = Math.max(Math.floor(e[b]) + 1, Math.ceil(e[b + 1]))
            for (let j = Math.floor(e[b]); j < to; j++) v += mag[j] * mag[j]
            const level = Math.log1p(400 * Math.sqrt(v))
            const rise = f > 1 ? Math.max(0, level - before[b]) : level
            now[b] = level
            sum += rise
            if (e[b] * (rate / n) < 160) low[f] += rise
        }
        all[f] = sum / count
    }
    for (const x of [all, low]) flatten(x)
    const hits: number[] = []
    let mean = 0
    for (const v of all) mean += v / frames
    for (let i = 2; i < frames - 2; i++) {
        const v = all[i]
        if (v < mean * 1.5 || v < all[i - 1] || v <= all[i + 1] || v < all[i - 2] || v < all[i + 2]) continue
        const t = (i + peak(all[i - 1], v, all[i + 1])) / ENV_PER_SEC + ENV_LEAD
        if (hits.length && t - hits[hits.length - 1] < 0.045) continue
        hits.push(t)
    }
    return { all, low, hits: Float32Array.from(hits) }
}
/** Where between three samples the top lies, from -0.5 to 0.5. */
const peak = (a: number, b: number, c: number) => {
    const d = a - 2 * b + c
    return d < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / d)) : 0
}
/** Takes out the slow part, so that loud passages do not outweigh the rest. */
const flatten = (x: Float32Array) => {
    const half = ENV_PER_SEC / 2
    const sums = new Float64Array(x.length + 1)
    for (let i = 0; i < x.length; i++) sums[i + 1] = sums[i] + x[i]
    for (let i = 0; i < x.length; i++) {
        const [a, b] = [Math.max(0, i - half), Math.min(x.length, i + half)]
        x[i] = Math.max(0, x[i] - (sums[b] - sums[a]) / (b - a))
    }
}

export interface Tempo {
    bpm: number
    /** Song time of a beat. */
    beat: number
    /** Song time of the first bar line, for bars of the given length. */
    bar: number
    /** Share of the stretch in which the beat holds. Low when the tempo changes. */
    steady: number
}
/** Strength and phase of a pulse. */
const pulse = (x: Float32Array, from: number, to: number, hz: number) => {
    const w = (2 * Math.PI * hz) / ENV_PER_SEC
    const [cr, sr] = [Math.cos(w), Math.sin(w)]
    let c = Math.cos(w * from)
    let s = Math.sin(w * from)
    let re = 0
    let im = 0
    for (let i = from; i < to; i++) {
        re += x[i] * c
        im += x[i] * s
        const next = c * cr - s * sr
        s = s * cr + c * sr
        c = next
    }
    return { size: Math.hypot(re, im), angle: Math.atan2(im, re) }
}
const at = (x: Float32Array, i: number) => {
    const k = Math.floor(i)
    return k < 0 || k + 1 >= x.length ? 0 : x[k] + (x[k + 1] - x[k]) * (i - k)
}

/**
 * Finds a steady tempo between two times. With `near`, only tempos within 4% of
 * it count, for refining one that is roughly known.
 */
export const findTempo = (o: Onsets, start: number, end: number, beatsPerBar = 4, near?: number): Tempo | undefined => {
    const from = Math.max(0, Math.floor((start - ENV_LEAD) * ENV_PER_SEC))
    const to = Math.min(o.all.length, Math.ceil(end * ENV_PER_SEC))
    const mix = new Float32Array(o.all.length)
    let energy = 0
    for (let i = from; i < to; i++) energy += mix[i] = o.all[i] + o.low[i] * 0.25
    if (to - from < ENV_PER_SEC * 2 || energy < 1) return
    const strength = (bpm: number) => pulse(mix, from, to, bpm / 60).size + 0.6 * pulse(mix, from, to, bpm / 30).size

    let guess = near ?? 0
    if (!near) {
        // How well the song matches itself one, two and four beats later
        const reach = ENV_PER_SEC * 4 + 8
        const ac = new Float32Array(reach)
        for (let lag = 20; lag < reach && lag < to - from; lag++) {
            let sum = 0
            for (let i = from; i < to - lag; i++) sum += mix[i] * mix[i + lag]
            ac[lag] = sum / (to - from - lag)
        }
        const around = (lag: number) => Math.max(at(ac, lag - 1), at(ac, lag), at(ac, lag + 1))
        let best = 0
        for (let bpm = 65; bpm <= 260; bpm *= 1.002) {
            const lag = (60 / bpm) * ENV_PER_SEC
            const score = (around(lag) + around(lag * 2) + 0.7 * around(Math.min(reach - 2, lag * 4))) * Math.exp(-0.5 * (Math.log2(bpm / 150) / 0.75) ** 2)
            if (score > best) [best, guess] = [score, bpm]
        }
    }
    const span = (to - from) / ENV_PER_SEC
    // Tempos this close still blur into one peak over the stretch
    let step = Math.min(0.5, 10 / span)
    let bpm = guess
    let best = -1
    for (let v = guess * (near ? 0.96 : 0.985); v <= guess * (near ? 1.04 : 1.015); v += step) {
        const s = strength(v)
        if (s > best) [best, bpm] = [s, v]
    }
    for (; step > 0.0005; step /= 2)
        for (const v of [bpm - step / 2, bpm + step / 2]) {
            const s = strength(v)
            if (s > best) [best, bpm] = [s, v]
        }
    // Songs are nearly always made at a round tempo. Take it if nobody could hear the difference
    for (const unit of [1, 0.5, 0.1, 0.01]) {
        const v = Math.round(bpm / unit) * unit
        if ((Math.abs(v - bpm) / bpm) * (span / 2) < 0.016) {
            bpm = +v.toFixed(2)
            break
        }
    }

    const period = 60 / bpm
    let beat = start
    let top = -1
    for (let p = 0; p < period; p += 0.0025) {
        let sum = 0
        for (let t = start + p; t < end; t += period) sum += at(mix, (t - ENV_LEAD) * ENV_PER_SEC)
        if (sum > top) [top, beat] = [sum, start + p]
    }
    // Hits next to beats say exactly where the beats are
    const off: number[] = []
    for (const h of o.hits) {
        if (h < start || h > end) continue
        const d = (h - beat) / period
        const r = (d - Math.round(d)) * period
        if (Math.abs(r) < 0.03) off.push(r)
    }
    off.sort((a, b) => a - b)
    if (off.length > 3) beat += off[off.length >> 1]

    let first = 0
    let most = -1
    for (let k = 0; k < Math.max(1, Math.round(beatsPerBar)); k++) {
        let sum = 0
        for (let t = beat + k * period; t < end; t += period * beatsPerBar) {
            const i = (t - ENV_LEAD) * ENV_PER_SEC
            sum += at(o.low, i) + 0.4 * at(o.all, i)
        }
        if (sum > most) [most, first] = [sum, k]
    }

    // Compare the phase of short pieces with the whole
    const angle = pulse(mix, from, to, bpm / 60).angle
    const piece = ENV_PER_SEC * 8
    let good = 0
    let total = 0
    for (let i = from; i + piece / 2 < to; i += piece) {
        const p = pulse(mix, i, Math.min(to, i + piece), bpm / 60)
        const d = Math.abs(((p.angle - angle + 3 * Math.PI) % (2 * Math.PI)) - Math.PI)
        let sum = 0
        for (let j = i; j < Math.min(to, i + piece); j++) sum += mix[j]
        if (sum < 5) continue
        total++
        if (d < 0.7) good++
    }
    return { bpm, beat, bar: beat + first * period, steady: total ? good / total : 0 }
}

export interface Part extends Tempo {
    /** Song time at which this tempo takes over. */
    start: number
}
/**
 * Tempos of a whole song. Short windows vote first. One tempo is the rule, so
 * the song is only split where at least two windows in a row agree on another.
 */
export const findSong = (o: Onsets, length: number, beatsPerBar = 4): Part[] => {
    const [size, hop] = [Math.min(12, length), 6]
    const wins: { start: number; end: number; bpm: number }[] = []
    for (let start = 0; start === 0 || start + size * 0.7 < length; start += hop) {
        const end = Math.min(length, start + size)
        const r = findTempo(o, start, end, beatsPerBar)
        if (r) wins.push({ start, end, bpm: r.bpm })
    }
    const alike = (a: number, b: number) => Math.abs(a / b - 1) < 0.015
    const whole: Part[] = []
    const add = (r?: Tempo) => r && whole.push({ ...r, start: 0 })
    const votes = wins.map((w) => wins.filter((v) => alike(v.bpm, w.bpm)).length)
    const winner = wins[votes.indexOf(Math.max(...votes))]
    add(winner && findTempo(o, 0, length, beatsPerBar, winner.bpm))
    add(findTempo(o, 0, length, beatsPerBar))
    whole.sort((a, b) => b.steady - a.steady)
    if (!whole.length || whole[0].steady >= 0.75) return whole.slice(0, 1)

    const runs: { start: number; end: number; bpm: number; count: number; lastStart: number; firstEnd: number }[] = []
    let run: (typeof runs)[0] | undefined
    for (const w of wins) {
        if (run && alike(w.bpm, run.bpm)) Object.assign(run, { end: w.end, lastStart: w.start, count: run.count + 1 })
        else runs.push((run = { ...w, count: 1, lastStart: w.start, firstEnd: w.end }))
    }
    const steady = runs.filter((r) => r.count > 1).filter((r, i, all) => !i || !alike(r.bpm, all[i - 1].bpm))
    if (steady.length < 2) return whole.slice(0, 1)
    const parts: Part[] = []
    steady.forEach((r, i) => {
        // Windows at the seams hear both tempos, so they are left out where possible
        const from = i && r.count > 2 ? r.start + hop : r.start
        const to = i < steady.length - 1 && r.count > 2 ? r.end - hop : r.end
        const found = findTempo(o, from, to, beatsPerBar, r.bpm)
        if (found) parts.push({ ...found, start: r.start })
    })
    const level = (t: number) => {
        const i = (t - ENV_LEAD) * ENV_PER_SEC
        return Math.max(at(o.all, i - 1), at(o.all, i), at(o.all, i + 1))
    }
    for (let i = 1; i < parts.length; i++) {
        const [a, b] = [parts[i - 1], parts[i]]
        const near = steady.find((r) => alike(r.bpm, b.bpm) && r.start === b.start)!
        const lo = Math.max(a.start + 1, near.start - hop)
        const hi = Math.min(length, near.firstEnd + hop)
        const [pa, pb] = [60 / a.bpm, 60 / b.bpm]
        let top = -1
        for (let t = b.beat + Math.ceil((lo - b.beat) / pb) * pb; t < hi; t += pb) {
            let [sum, count] = [0, 0]
            for (let u = a.beat + Math.ceil((lo - a.beat) / pa) * pa; u < t - pa * 0.4; u += pa) (sum += level(u)), count++
            for (let u = t; u < hi; u += pb) (sum += level(u)), count++
            // The first beat of the new tempo can fit both. The earlier one is right
            if (sum / count > top * 1.01) [top, b.start] = [sum / count, t]
        }
    }
    if (parts[0]) parts[0].start = 0
    return parts
}
