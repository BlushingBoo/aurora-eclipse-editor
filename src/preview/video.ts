import { ArrayBufferTarget, Muxer } from 'mp4-muxer'
import { AudioEngine, soundEvents } from '../audio/engine'
import { Timing } from '../model/tempo'
import { Score } from '../model/types'
import { settings } from '../store/settings'
import { loaded } from '../timeline/sprites'
import { drawBackdrop } from './backdrop'
import { PREVIEW_ASSETS, Stage } from './stage'
import { drawStars, starsLift } from './starsIntro'

export interface Intro {
    on: boolean
    style: 'basic' | 'stars'
    title: string
    credits: string
    tier: string
    level: string
    seconds: number
    accent: string
    cover?: ImageBitmap
}
export interface VideoOptions {
    height: 720 | 1080
    fps: number
    codec: 'avc' | 'hevc'
    music: boolean
    sounds: boolean
    delay: number
    from: number
    to: number
    fadeOut: number
    waypoints: boolean
    /** Without one the stage stands on the mask alone. */
    background?: HTMLImageElement | HTMLVideoElement
    videoOffset: number
    videoSync: boolean
    intro: Intro
}

const RATE = 48000

const codecString = (o: VideoOptions) => {
    const fast = o.fps > 60
    if (o.codec === 'hevc') return fast ? 'hvc1.1.6.L153.B0' : 'hvc1.1.6.L123.B0'
    return fast ? 'avc1.640034' : 'avc1.64002a'
}
export const videoConfig = (o: VideoOptions): VideoEncoderConfig => ({
    codec: codecString(o),
    width: (o.height * 16) / 9,
    height: o.height,
    framerate: o.fps,
    bitrate: Math.round((o.height === 1080 ? 9e6 : 5e6) * Math.max(1, o.fps / 60) * (o.codec === 'hevc' ? 0.6 : 1)),
    ...(o.codec === 'avc' ? { avc: { format: 'avc' as const } } : { hevc: { format: 'hevc' as const } }),
})
export const canEncode = async (o: VideoOptions) => {
    if (typeof VideoEncoder === 'undefined') return false
    try {
        return !!(await VideoEncoder.isConfigSupported(videoConfig(o))).supported
    } catch {
        return false
    }
}

/** Mixes the song and the hit sounds of the exported stretch. */
const mix = async (o: VideoOptions, score: Score, timing: Timing, audio: AudioEngine, lead: number, total: number) => {
    const ctx = new OfflineAudioContext(2, Math.ceil(total * RATE), RATE)
    const master = ctx.createGain()
    master.gain.value = settings.volMaster
    const limiter = ctx.createDynamicsCompressor()
    limiter.threshold.value = -3
    limiter.ratio.value = 12
    master.connect(limiter).connect(ctx.destination)
    if (o.fadeOut > 0) {
        master.gain.setValueAtTime(settings.volMaster, Math.max(0, total - o.fadeOut))
        master.gain.linearRampToValueAtTime(0, total)
    }
    /** Output time of a chart time. */
    const at = (t: number) => lead + o.delay + t - o.from
    if (o.music && audio.music) {
        const s = ctx.createBufferSource()
        const g = ctx.createGain()
        s.buffer = audio.music
        s.connect(g).connect(master)
        g.gain.value = settings.volMusic
        if (o.delay > 0) {
            g.gain.setValueAtTime(0, lead)
            g.gain.linearRampToValueAtTime(settings.volMusic, lead + o.delay)
        }
        const start = at(score.musicOffset / 1000)
        const into = Math.max(0, lead - start)
        if (into < audio.music.duration) s.start(Math.max(lead, start), into)
    }
    if (o.sounds) {
        const g = ctx.createGain()
        g.gain.value = settings.volSe
        g.connect(master)
        for (const e of soundEvents(score, timing)) {
            const buffer = audio.sample(e.sound)
            if (!buffer || e.time < o.from || e.time > o.to) continue
            const s = ctx.createBufferSource()
            s.buffer = buffer
            s.connect(g)
            s.start(at(e.time))
            if (e.until) {
                s.loop = true
                s.stop(at(Math.min(e.until, o.to)))
            }
        }
    }
    return ctx.startRendering()
}

const encodeAudio = async (buffer: AudioBuffer, codec: 'aac' | 'opus', add: (c: EncodedAudioChunk, m?: EncodedAudioChunkMetadata) => void) => {
    let failure: unknown
    const encoder = new AudioEncoder({ output: add, error: (e) => (failure = e) })
    encoder.configure({ codec: codec === 'aac' ? 'mp4a.40.2' : 'opus', sampleRate: RATE, numberOfChannels: 2, bitrate: 192_000 })
    const [l, r] = [buffer.getChannelData(0), buffer.getChannelData(1)]
    const size = 4800
    for (let i = 0; i < buffer.length; i += size) {
        const n = Math.min(size, buffer.length - i)
        const data = new Float32Array(n * 2)
        data.set(l.subarray(i, i + n))
        data.set(r.subarray(i, i + n), n)
        const chunk = new AudioData({ format: 'f32-planar', sampleRate: RATE, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((i / RATE) * 1e6), data })
        encoder.encode(chunk)
        chunk.close()
        if (encoder.encodeQueueSize > 50) await new Promise((x) => setTimeout(x, 5))
    }
    await encoder.flush()
    encoder.close()
    if (failure) throw failure
}

const seekVideo = (v: HTMLVideoElement, time: number) =>
    new Promise<void>((done) => {
        if (Math.abs(v.currentTime - time) < 1e-3 && v.readyState >= 2) return done()
        const finish = () => {
            clearTimeout(timer)
            v.removeEventListener('seeked', finish)
            done()
        }
        const timer = setTimeout(finish, 1500)
        v.addEventListener('seeked', finish)
        v.currentTime = time
    })

export const exportVideo = async (o: VideoOptions, score: Score, audio: AudioEngine, progress: (p: number) => void, signal: AbortSignal) => {
    const timing = new Timing(score)
    const stage = new Stage(score)
    const lead = o.intro.on ? o.intro.seconds : 0
    const total = lead + o.delay + o.to - o.from
    await loaded(PREVIEW_ASSETS())
    await audio.unlock()

    const config = videoConfig(o)
    const canvas = document.createElement('canvas')
    canvas.width = config.width
    canvas.height = config.height
    const ctx = canvas.getContext('2d', { alpha: false })!

    const withAudio = o.music || o.sounds
    const aac = withAudio && typeof AudioEncoder !== 'undefined' && (await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: RATE, numberOfChannels: 2, bitrate: 192_000 })).supported
    const muxer = new Muxer({
        target: new ArrayBufferTarget(),
        fastStart: 'in-memory',
        video: { codec: o.codec, width: config.width, height: config.height, frameRate: o.fps },
        ...(withAudio ? { audio: { codec: aac ? ('aac' as const) : ('opus' as const), numberOfChannels: 2, sampleRate: RATE } } : {}),
    })
    let failure: unknown
    const encoder = new VideoEncoder({ output: (c, m) => muxer.addVideoChunk(c, m), error: (e) => (failure = e) })
    encoder.configure(config)

    const still = o.background
    const frames = Math.round(total * o.fps)
    try {
        for (let i = 0; i < frames; i++) {
            if (signal.aborted) throw new DOMException('Cancelled', 'AbortError')
            if (failure) throw failure
            const out = i / o.fps
            const t = o.from - o.delay + out - lead
            // The Ensemble Stars slide lifts off the running stage, the basic one covers it
            if (out < lead && !(o.intro.style === 'stars' && starsLift(o.intro, out))) drawIntro(ctx, canvas.width, canvas.height, o.intro, out, still)
            else {
                let picture: typeof still | undefined = still
                if (still instanceof HTMLVideoElement) {
                    const v = t - (o.videoSync ? score.musicOffset / 1000 : 0) + o.videoOffset
                    // A negative start waits on black, and the clip loops once it runs out
                    if (v < 0) picture = undefined
                    else await seekVideo(still, v % Math.max(0.1, still.duration))
                }
                drawBackdrop(ctx, canvas.width, canvas.height, picture, still instanceof HTMLVideoElement)
                stage.draw(ctx, canvas.width, canvas.height, t, { waypoints: o.waypoints, from: o.from > 0 || o.delay || lead ? o.from : undefined })
                if (out < lead) drawIntro(ctx, canvas.width, canvas.height, o.intro, out, still)
                const left = total - out
                if (o.fadeOut > 0 && left < o.fadeOut) {
                    ctx.fillStyle = `rgba(0,0,0,${1 - left / o.fadeOut})`
                    ctx.fillRect(0, 0, canvas.width, canvas.height)
                }
            }
            const frame = new VideoFrame(canvas, { timestamp: Math.round(out * 1e6), duration: Math.round(1e6 / o.fps) })
            encoder.encode(frame, { keyFrame: i % (o.fps * 2) === 0 })
            frame.close()
            while (encoder.encodeQueueSize > 8) await new Promise((r) => setTimeout(r, 2))
            if (i % 10 === 0) {
                progress((i / frames) * 0.95)
                await new Promise((r) => setTimeout(r))
            }
        }
        await encoder.flush()
        if (failure) throw failure
        if (withAudio) await encodeAudio(await mix(o, score, timing, audio, lead, total), aac ? 'aac' : 'opus', (c, m) => muxer.addAudioChunk(c, m))
    } finally {
        if (encoder.state !== 'closed') encoder.close()
    }
    muxer.finalize()
    progress(1)
    return new Blob([muxer.target.buffer], { type: 'video/mp4' })
}

/** Title card: the cover sits on the left, the level stamp hangs off its corner. */
export const drawIntro = (ctx: CanvasRenderingContext2D, w: number, h: number, o: Intro, t: number, background?: VideoOptions['background']) => {
    if (o.style === 'stars') return drawStars(ctx, w, h, o, t)
    const px = h / 720
    const font = '"Noto Sans", "Noto Sans JP", "Noto Sans KR", system-ui, sans-serif'
    drawBackdrop(ctx, w, h, background)
    const fade = Math.min(1, t / 0.4, (o.seconds - t) / 0.4)
    ctx.globalAlpha = Math.max(0, fade)
    ctx.fillStyle = 'rgba(10,12,30,0.72)'
    ctx.fillRect(0, h * 0.2, w, h * 0.6)
    ctx.fillStyle = o.accent
    ctx.fillRect(0, h * 0.2, w, 5 * px)
    ctx.fillRect(0, h * 0.8 - 5 * px, w, 5 * px)
    const side = 330 * px
    const x = 150 * px
    const y = h / 2 - side / 2
    if (o.cover) ctx.drawImage(o.cover, x, y, side, side)
    else {
        ctx.fillStyle = 'rgba(255,255,255,0.08)'
        ctx.fillRect(x, y, side, side)
    }
    const left = x + side + 70 * px
    const width = w - left - 90 * px
    ctx.textAlign = 'left'
    ctx.textBaseline = 'alphabetic'
    ctx.fillStyle = '#fff'
    let size = 58 * px
    ctx.font = `700 ${size}px ${font}`
    const wide = ctx.measureText(o.title).width
    if (wide > width) ctx.font = `700 ${(size *= Math.max(0.5, width / wide))}px ${font}`
    ctx.fillText(o.title, left, h / 2 - 30 * px, width)
    ctx.font = `500 ${27 * px}px ${font}`
    ctx.fillStyle = '#d5daf5'
    o.credits.split('\n').slice(0, 5).forEach((line, i) => ctx.fillText(line, left, h / 2 + (22 + i * 38) * px, width))
    if (o.level) {
        const [, base, plus] = /^(.*?)(\+?)$/.exec(o.level.trim())!
        const r = 58 * px
        const [cx, cy] = [x + side, y + side]
        ctx.fillStyle = o.accent
        ctx.beginPath()
        ctx.arc(cx, cy, r, 0, Math.PI * 2)
        ctx.fill()
        ctx.lineWidth = 5 * px
        ctx.strokeStyle = '#fff'
        ctx.stroke()
        ctx.fillStyle = '#fff'
        ctx.textAlign = 'center'
        ctx.font = `800 ${46 * px}px ${font}`
        const shift = plus ? 9 * px : 0
        ctx.fillText(base, cx - shift, cy + 16 * px)
        if (plus) {
            const bw = ctx.measureText(base).width
            ctx.font = `800 ${32 * px}px ${font}`
            ctx.fillText('+', cx - shift + bw / 2 + 12 * px, cy - 2 * px)
        }
        if (o.tier) {
            ctx.font = `700 ${22 * px}px ${font}`
            ctx.fillText(o.tier, cx, cy + r + 28 * px)
        }
    }
    ctx.globalAlpha = 1
}
