import type { Mp3Job } from './mp3.worker'

export const PREVIEW_FADE = 0.5

/** Copies a stretch of audio with linear fades at both ends. */
export const slice = (channels: Float32Array[], sampleRate: number, from: number, to: number, fade: number) => {
    const a = Math.max(0, Math.round(from * sampleRate))
    const b = Math.min(channels[0].length, Math.round(to * sampleRate))
    const ramp = Math.min(Math.round(fade * sampleRate), (b - a) >> 1)
    return channels.map((c) => {
        const out = c.slice(a, b)
        for (let i = 0; i < ramp; i++) {
            out[i] *= i / ramp
            out[out.length - 1 - i] *= i / ramp
        }
        return out
    })
}

/** Encodes constant bit rate MP3 off the main thread. */
export const encodeMp3 = (channels: Float32Array[], sampleRate: number, kbps: number, onProgress: (p: number) => void) =>
    new Promise<Blob>((resolve, reject) => {
        const worker = new Worker(new URL('./mp3.worker.ts', import.meta.url), { type: 'module' })
        worker.onmessage = (e: MessageEvent<{ progress?: number; blob?: Blob }>) => {
            if (e.data.progress !== undefined) onProgress(e.data.progress)
            if (e.data.blob) {
                worker.terminate()
                resolve(e.data.blob)
            }
        }
        worker.onerror = (e) => {
            worker.terminate()
            reject(new Error(e.message))
        }
        worker.postMessage({ channels, sampleRate, kbps } satisfies Mp3Job, channels.map((c) => c.buffer as ArrayBuffer))
    })

/** MP3 allows few sample rates, so anything else is converted first. */
export const cutToMp3 = async (music: AudioBuffer, from: number, to: number, fade: number, kbps: number, onProgress: (p: number) => void) => {
    let source = music
    if (![32000, 44100, 48000].includes(music.sampleRate)) {
        const ctx = new OfflineAudioContext(Math.min(2, music.numberOfChannels), Math.ceil(music.duration * 44100), 44100)
        const s = ctx.createBufferSource()
        s.buffer = music
        s.connect(ctx.destination)
        s.start()
        source = await ctx.startRendering()
    }
    const channels = Array.from({ length: Math.min(2, source.numberOfChannels) }, (_, i) => source.getChannelData(i))
    return encodeMp3(slice(channels, source.sampleRate, from, to, fade), source.sampleRate, kbps, onProgress)
}
