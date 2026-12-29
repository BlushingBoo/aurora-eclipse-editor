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

/** Where new sounds begin. */
export interface Onsets {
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
        }
        all[f] = sum / count
    }
    flatten(all)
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
    return { hits: Float32Array.from(hits) }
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
