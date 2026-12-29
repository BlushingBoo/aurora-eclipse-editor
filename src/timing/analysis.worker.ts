import { findSong, findTempo, onsets, Onsets, Part, spectrogram, Tempo } from './spectrum'

export type Ask = { pcm: Float32Array; rate: number } | { id: number; start: number; end: number; beats: number; near?: number } | { id: number; song: number; beats: number }
export type Reply = { from: number; bands: Uint8Array } | { hits: Float32Array } | { id: number; tempo?: Tempo; parts?: Part[] }

let heard: Onsets | undefined
const send = (m: Reply, move: Transferable[] = []) => (postMessage as (m: Reply, t: Transferable[]) => void)(m, move)

onmessage = (e: MessageEvent<Ask>) => {
    const q = e.data
    if ('pcm' in q) {
        spectrogram(q.pcm, q.rate, (from, bands) => send({ from, bands }, [bands.buffer as ArrayBuffer]))
        heard = onsets(q.pcm, q.rate)
        send({ hits: heard.hits })
    } else if ('song' in q) send({ id: q.id, parts: heard && findSong(heard, q.song, q.beats) })
    else send({ id: q.id, tempo: heard && findTempo(heard, q.start, q.end, q.beats, q.near) })
}
