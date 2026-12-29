import { onsets, spectrogram } from './spectrum'

export type Ask = { pcm: Float32Array; rate: number }
export type Reply = { from: number; bands: Uint8Array } | { hits: Float32Array }

const send = (m: Reply, move: Transferable[] = []) => (postMessage as (m: Reply, t: Transferable[]) => void)(m, move)

onmessage = (e: MessageEvent<Ask>) => {
    const { pcm, rate } = e.data
    spectrogram(pcm, rate, (from, bands) => send({ from, bands }, [bands.buffer as ArrayBuffer]))
    send({ hits: onsets(pcm, rate).hits })
}
