import { TempoDetectError, type DetectTempoOptions, type InferenceOutput } from '../types'
import { copyMono } from './pcm'
import type { FromDetectWorker, TestBackendMode, ToDetectWorker } from './protocol'

function resolveBaseUrl(): string {
    const base = import.meta.env.BASE_URL
    if (typeof location !== 'undefined') {
        return new URL(base, location.href).href
    }
    return base
}

// Each request owns a worker. Terminating it also interrupts synchronous inference.
export async function detectTempo(
    buffer: AudioBuffer,
    { signal, onProgress }: DetectTempoOptions,
    backendMode: TestBackendMode = 'auto',
): Promise<InferenceOutput> {
    const aborted = () => new TempoDetectError('aborted', 'Tempo detection was canceled.')
    if (signal.aborted) throw aborted()

    const worker = new Worker(new URL('./detect.worker.ts', import.meta.url), { type: 'module' })
    // Copy while the worker starts. Stop copying if startup fails.
    let running = true
    const send = async () => {
        const mono = await copyMono(buffer, () => running)
        if (!mono || !running) return
        const request: ToDetectWorker = {
            baseUrl: resolveBaseUrl(),
            mono,
            sampleRate: buffer.sampleRate,
            backendMode,
        }
        worker.postMessage(request, [mono.buffer])
    }

    let cancel!: () => void
    try {
        return await new Promise<InferenceOutput>((resolve, reject) => {
            cancel = () => {
                running = false
                reject(aborted())
            }
            signal.addEventListener('abort', cancel, { once: true })
            worker.onmessage = ({ data }: MessageEvent<FromDetectWorker>) => {
                switch (data.type) {
                    case 'progress':
                        onProgress?.(data.progress)
                        return
                    case 'result':
                        resolve(data.output)
                        return
                    case 'error':
                        reject(new TempoDetectError(data.code, data.message))
                }
            }
            worker.onerror = (event) => {
                reject(
                    new TempoDetectError(
                        'runtimeError',
                        event.message || 'The tempo detection worker crashed.',
                    ),
                )
            }
            worker.onmessageerror = () => {
                reject(
                    new TempoDetectError(
                        'runtimeError',
                        'Failed to decode a message from the tempo detection worker.',
                    ),
                )
            }
            void send().catch(reject)
        })
    } finally {
        running = false
        signal.removeEventListener('abort', cancel)
        worker.terminate()
    }
}
