/** Beats and tempos of a song, heard by Next SEKAI Editor's model (src/tempoDetect, AGPL-3.0-or-later). */
import { detectTempo } from '../tempoDetect/inference/client'
import { readerTimingEvents } from '../tempoDetect/reader'
import {
    DEFAULT_FROZEN_BEAT_A, DEFAULT_FROZEN_BEAT_B, DEFAULT_FROZEN_BEAT_THRESHOLD, DEFAULT_FROZEN_LATENCY_S,
} from '../tempoDetect/reader/calibration'
import { SNAP_MARGIN } from '../tempoDetect/reader/decode'
import { coversPulse, fitAt, fitGrown, fitQuick, kept, lineBpm, snapFree } from '../tempoDetect/reader/fit'
import { findPeaks, Platt, sanitizeInputs } from '../tempoDetect/reader/primitives'
import type { InferenceOutput, InferenceProgress } from '../tempoDetect/types'
import { MAX_BPM } from './draft'

export interface Heard {
    /** Tempos in order. Each starts a bar at its time, in song seconds. */
    parts: { time: number; bpm: number; meter: number }[]
    beats: Float64Array
    weights: Float64Array
    /** The song gave the model too little to go by. */
    unsure: boolean
}

export const understand = ({ result, logits }: InferenceOutput, duration: number): Heard => {
    const { beat } = sanitizeInputs({ beat: logits.beat, bar: logits.bar })
    const peaks = findPeaks(beat, new Platt(DEFAULT_FROZEN_BEAT_A, DEFAULT_FROZEN_BEAT_B), DEFAULT_FROZEN_BEAT_THRESHOLD, DEFAULT_FROZEN_LATENCY_S, 'centroid')
    return {
        parts: readerTimingEvents(result, duration, 60 / MAX_BPM).map(({ timeS, bpm, meter }) => ({ time: timeS, bpm, meter })),
        beats: peaks.times,
        weights: peaks.probs,
        unsure: !!result.fallback,
    }
}

const known = new WeakMap<AudioBuffer, Heard>()
/** The first song downloads the model, which the browser then keeps. A song is only analyzed once. */
export const hear = async (music: AudioBuffer, signal: AbortSignal, onProgress: (p: InferenceProgress) => void) => {
    let heard = known.get(music)
    if (!heard) known.set(music, (heard = understand(await detectTempo(music, { signal, onProgress }), music.duration)))
    return heard
}

/** The steady beat between two times. `near` is a tempo already in place, to tell half from double. */
export const fitBeat = (h: Heard, start: number, end: number, near?: number) => {
    const inside = [...h.beats.keys()].filter((i) => h.beats[i] >= start - 0.05 && h.beats[i] < end - 0.02)
    const pt = Float64Array.from(inside, (i) => h.beats[i])
    const pw = Float64Array.from(inside, (i) => h.weights[i])
    let line = fitGrown(pt, pw, start, end) ?? fitQuick(pt, pw, start, end, 4)
    if (!line) return
    const steady = coversPulse(line)
    if (near) {
        const far = (f: number) => Math.abs(Math.log2((lineBpm(line!) * f) / near))
        const factor = [1, 0.5, 2].reduce((a, b) => (far(b) < far(a) - 0.05 ? b : a))
        if (factor !== 1) {
            const period = line.period / factor
            // Every other beat goes, so the ones that stay are those next to the section's start
            const origin = factor < 1 ? line.origin + Math.round((start - line.origin) / line.period) * line.period : line.origin
            line = fitAt(pt, pw, origin, period, start, end) ?? { ...line, origin, period }
        }
    }
    const { ks, ts, ws } = kept(pt, pw, line.origin, line.period)
    const [bpm, beat] = ks.length < 2 ? [lineBpm(line), line.origin] : snapFree(line, ks, ts, ws, false, SNAP_MARGIN)
    return { bpm, beat, steady }
}
