import { Mp3Encoder } from '@breezystack/lamejs'

export interface Mp3Job {
    channels: Float32Array[]
    sampleRate: number
    kbps: number
}

const BLOCK = 1152

const toInt16 = (f: Float32Array) => {
    const out = new Int16Array(f.length)
    for (let i = 0; i < f.length; i++) out[i] = Math.max(-1, Math.min(1, f[i])) * 0x7fff
    return out
}

self.onmessage = (e: MessageEvent<Mp3Job>) => {
    const { channels, sampleRate, kbps } = e.data
    const [l, r] = channels.map(toInt16)
    const encoder = new Mp3Encoder(channels.length, sampleRate, kbps)
    const parts: Uint8Array[] = []
    const keep = (p: Uint8Array | Int8Array) => p.length && parts.push(new Uint8Array(p))
    for (let i = 0; i < l.length; i += BLOCK) {
        const a = l.subarray(i, i + BLOCK)
        keep(r ? encoder.encodeBuffer(a, r.subarray(i, i + BLOCK)) : encoder.encodeBuffer(a))
        if (i % (BLOCK * 200) === 0) self.postMessage({ progress: i / l.length })
    }
    keep(encoder.flush())
    self.postMessage({ blob: new Blob(parts as BlobPart[], { type: 'audio/mpeg' }) })
}
