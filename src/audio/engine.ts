import { SteadyClock } from './clock'
import { Editor } from '../editor/editor'
import { Timing } from '../model/tempo'
import { Note, ofKind, Score, Sfx } from '../model/types'
import { settings } from '../store/settings'
import { RES } from '../timeline/sprites'

type Sound = 'perfect' | 'flick' | 'tick' | 'connect'
export interface SoundEvent {
    time: number
    sound: string
    /** Set for connector loops. */
    until?: number
}

const variant = (s: Sound, sfx: Sfx) => (sfx < 2 ? s : s + sfx)

/** Every sound a perfect play would make, in chart seconds. */
export const soundEvents = (score: Score, timing: Timing): SoundEvent[] => {
    const out: SoundEvent[] = []
    const seen = new Set<string>()
    const loops = new Map<string, [number, number][]>()
    for (const n of ofKind(score, 'note')) {
        if (n.step === 'hidden' || n.sfx === 1) continue
        const sound = variant(n.flick !== 'none' ? 'flick' : n.role === 'mid' || n.role === 'end' ? 'tick' : 'perfect', n.sfx)
        // Chords play each sound once, or they get louder with every note
        if (seen.has(sound + n.tick)) continue
        seen.add(sound + n.tick)
        out.push({ time: timing.toSec(n.tick), sound })
    }
    for (const h of score.holds.values()) {
        const chain = [h.start, ...h.mids, h.end].map((id) => score.objs.get(id) as Note)
        for (let i = 1; i < chain.length; i++) {
            const { connSfx } = chain[i]
            // Stretches that run backwards in time make no sound
            if (connSfx === 1 || chain[i].tick <= chain[i - 1].tick) continue
            const sound = variant('connect', connSfx)
            loops.set(sound, [...(loops.get(sound) ?? []), [timing.toSec(chain[i - 1].tick), timing.toSec(chain[i].tick)]])
        }
    }
    // As in MMW4A, holds with the same sound share one loop, or it would get louder with every hold
    for (const [sound, spans] of loops) {
        let last: SoundEvent | undefined
        for (const [time, until] of spans.sort((a, b) => a[0] - b[0])) {
            if (last && time <= last.until! + 0.005) last.until = Math.max(last.until!, until)
            else out.push((last = { time, until, sound }))
        }
    }
    return out.sort((a, b) => a.time - b.time)
}

const LOOKAHEAD = 0.35

export class AudioEngine {
    readonly ctx = new AudioContext({ latencyHint: 'interactive' })
    music?: AudioBuffer
    playing = false
    rate = 1
    private samples = new Map<string, AudioBuffer>()
    readonly master = this.ctx.createGain()
    readonly musicGain = this.ctx.createGain()
    private seGain = this.ctx.createGain()
    private clickGain = this.ctx.createGain()
    private source?: AudioBufferSourceNode
    private live = new Set<AudioBufferSourceNode>()
    /** Everything the current playback sounds through. It is cut off as a whole, so nothing can ring on. */
    private run?: { music: GainNode; se: GainNode; click: GainNode }
    /** Counts starts and stops, so that a start still waiting for its sounds can be called off. */
    private ticket = 0
    starting = false
    private startedAt = 0
    private from = 0
    private events: SoundEvent[] = []
    private nextEvent = 0
    private nextBeat = 0
    private timer = 0
    private loading?: Promise<void>

    constructor(private editor: Editor) {
        for (const g of [this.musicGain, this.seGain, this.clickGain]) g.connect(this.master)
        const limiter = this.ctx.createDynamicsCompressor()
        limiter.threshold.value = -3
        limiter.ratio.value = 12
        limiter.attack.value = 0.002
        this.master.connect(limiter).connect(this.ctx.destination)
        this.applyVolumes()
    }
    applyVolumes() {
        const t = this.ctx.currentTime
        this.master.gain.setTargetAtTime(settings.volMaster, t, 0.01)
        this.musicGain.gain.setTargetAtTime(settings.volMusic, t, 0.01)
        this.seGain.gain.setTargetAtTime(settings.volSe, t, 0.01)
        this.clickGain.gain.setTargetAtTime(settings.metronome ? settings.volMetronome : 0, t, 0.01)
    }
    /** Browsers only allow sound after a tap, so this runs on the first one. */
    unlock() {
        void this.ctx.resume()
        this.loading ??= this.loadSamples()
        return this.loading
    }
    async loadSamples() {
        const names = (['perfect', 'flick', 'tick', 'connect'] as Sound[]).flatMap((s) => [s, s + '2', s + '3', s + '4'])
        const files: [string, string][] = [
            ...names.map((n): [string, string] => [n, `sound/aurora01/${n}.mp3`]),
            ['strong', 'sound/Metronome-Strong.ogg'],
            ['weak', 'sound/Metronome-Weak.ogg'],
        ]
        await Promise.all(
            files.map(async ([name, path]) => {
                try {
                    const data = await (await fetch(RES + path)).arrayBuffer()
                    const buffer = await this.ctx.decodeAudioData(data)
                    this.samples.set(name, name.startsWith('connect') ? trimSilence(this.ctx, buffer) : buffer)
                } catch {
                    // Older Safari cannot decode Ogg; the metronome falls back to a beep
                    if (name === 'strong' || name === 'weak') this.samples.set(name, beep(this.ctx, name === 'strong' ? 1600 : 1000))
                }
            }),
        )
    }
    sample(name: string) {
        return this.samples.get(name)
    }

    get offset() {
        return this.editor.score.musicOffset / 1000
    }
    /** How long sound takes to be heard, in seconds, according to the browser. */
    get reported() {
        return this.ctx.outputLatency || this.ctx.baseLatency || 0
    }
    /** The same with what the user added, since browsers often do not know what headphones do. */
    get latency() {
        return this.reported + (settings.delayPicture ? settings.soundDelay / 1000 : 0)
    }
    /** Chart time the listener hears right now. */
    get time() {
        if (!this.playing) return this.from
        return Math.max(this.from, this.from + (this.ctx.currentTime - this.startedAt - this.latency) * this.rate)
    }
    private readonly steady = new SteadyClock()
    /** The same for a picture drawn at `at`, the time of its frame, without the jumps of the audio clock. */
    frameTime(at: number) {
        const { time } = this
        // It stands still until the first sound is out
        if (this.playing && time > this.from) return this.steady.read(at, time, this.rate)
        this.steady.reset()
        return time
    }
    get duration() {
        let last = 0
        for (const o of this.editor.score.objs.values()) if (o.tick > last) last = o.tick
        return Math.max((this.music?.duration ?? 0) + this.offset, this.editor.timing.toSec(last) + 2)
    }

    async play(from: number, rate = this.rate) {
        const ticket = ++this.ticket
        if (!this.playing) this.from = from
        this.starting = true
        this.hush()
        await this.unlock()
        if (ticket !== this.ticket) return
        this.stop()
        const to = (out: AudioNode) => {
            const g = this.ctx.createGain()
            g.connect(out)
            return g
        }
        this.run = { music: to(this.musicGain), se: to(this.seGain), click: to(this.clickGain) }
        this.rate = rate
        this.from = from
        this.steady.reset()
        this.startedAt = this.ctx.currentTime + 0.06
        this.playing = true
        if (this.music) {
            const s = this.ctx.createBufferSource()
            s.buffer = this.music
            s.playbackRate.value = rate
            s.connect(this.run.music)
            const into = from - this.offset
            if (into < this.music.duration) s.start(into >= 0 ? this.startedAt : this.startedAt - into / rate, Math.max(0, into))
            this.source = s
        }
        this.rebuild(true)
        this.timer = window.setInterval(() => this.schedule(), 80)
        this.schedule()
    }
    stop() {
        this.ticket++
        this.starting = false
        if (!this.playing) return
        this.from = this.time
        this.playing = false
        clearInterval(this.timer)
        for (const s of [this.source, ...this.live]) {
            try {
                s?.stop()
            } catch {
                // never started
            }
        }
        this.live.clear()
        this.source = undefined
        for (const g of Object.values(this.run ?? {})) g.disconnect()
        this.run = undefined
    }
    /** Picks up chart edits made while the song runs. */
    rebuild(fromStart = false) {
        this.events = soundEvents(this.editor.score, this.editor.timing)
        const now = fromStart ? this.from : this.from + (this.ctx.currentTime + LOOKAHEAD - this.startedAt) * this.rate
        this.nextEvent = this.events.findIndex((e) => e.time >= now - 1e-4)
        if (this.nextEvent < 0) this.nextEvent = this.events.length
        if (fromStart) {
            for (const e of this.events) if (e.until && e.time < now && e.until > now) this.fire({ ...e, time: now })
            this.nextBeat = Math.ceil(this.editor.timing.toTick(now) / 480 - 1e-6) * 480
        }
    }
    private at(time: number) {
        return this.startedAt + (time - this.from) / this.rate
    }
    private fire(e: SoundEvent, out = this.run?.se) {
        const buffer = this.samples.get(e.sound)
        if (!buffer || !out) return
        const s = this.ctx.createBufferSource()
        s.buffer = buffer
        s.connect(out)
        s.start(Math.max(this.ctx.currentTime, this.at(e.time)))
        if (e.until) {
            s.loop = true
            s.stop(Math.max(0, this.at(e.until)))
        }
        this.live.add(s)
        s.onended = () => this.live.delete(s)
    }
    /** Lets a single sound be heard right away, or half a second of a hold's. */
    async tryOut(kind: Sound, sfx: Sfx) {
        await this.unlock()
        this.trial?.stop()
        this.trial = undefined
        const buffer = sfx !== 1 && this.samples.get(variant(kind, sfx))
        if (!buffer) return
        const s = this.ctx.createBufferSource()
        s.buffer = buffer
        s.loop = kind === 'connect'
        s.connect(this.seGain)
        s.start()
        if (s.loop) s.stop(this.ctx.currentTime + 0.5)
        this.trial = s
    }
    private trial?: AudioBufferSourceNode
    private snippet?: { source: AudioBufferSourceNode; gain: GainNode }
    private hearing = 0
    /** Lets a moment of the song be heard, fading out, as gorenganhunter's editor does wherever its cursor goes. */
    async hear(time: number, seconds: number) {
        const ticket = ++this.hearing
        // Resuming can take until the finger lifts. Only the latest spot is worth hearing by then
        if (this.ctx.state !== 'running') await this.unlock().then(() => this.ctx.resume())
        if (ticket !== this.hearing || this.playing || this.starting) return
        this.hush()
        const into = time - this.offset
        if (!this.music || seconds <= 0 || into < 0 || into >= this.music.duration) return
        const source = this.ctx.createBufferSource()
        const gain = this.ctx.createGain()
        source.buffer = this.music
        source.connect(gain).connect(this.musicGain)
        const t = this.ctx.currentTime
        gain.gain.setValueAtTime(0, t)
        gain.gain.linearRampToValueAtTime(1, t + 0.004)
        gain.gain.linearRampToValueAtTime(0, t + seconds)
        source.start(t, into, seconds)
        source.onended = () => gain.disconnect()
        this.snippet = { source, gain }
    }
    /** Ends it early, quickly but without a click. */
    hush() {
        this.hearing++
        if (!this.snippet) return
        const { source, gain } = this.snippet
        this.snippet = undefined
        const t = this.ctx.currentTime
        gain.gain.cancelScheduledValues(t)
        gain.gain.setTargetAtTime(0, t, 0.004)
        source.stop(t + 0.03)
    }
    private schedule() {
        const until = this.from + (this.ctx.currentTime + LOOKAHEAD - this.startedAt) * this.rate
        while (this.nextEvent < this.events.length && this.events[this.nextEvent].time < until) this.fire(this.events[this.nextEvent++])
        const { timing } = this.editor
        for (; timing.toSec(this.nextBeat) < until; this.nextBeat += 480) {
            const strong = timing.measureToTick(timing.measureAt(this.nextBeat)) === this.nextBeat
            this.fire({ time: timing.toSec(this.nextBeat), sound: strong ? 'strong' : 'weak' }, this.run?.click)
        }
    }

    async setMusic(file?: Blob) {
        this.stop()
        this.hush()
        this.music = file ? await this.ctx.decodeAudioData(await file.arrayBuffer()) : undefined
    }
    /** How loud the left and right channel are over time, for drawing. Averages rather than peaks, as in MMW4A. */
    loudness(perSec = 200) {
        if (!this.music) return
        const { sampleRate, length } = this.music
        const size = sampleRate / perSec
        const envelope = (channel: number) => {
            const c = this.music!.getChannelData(channel)
            const data = new Float32Array(Math.ceil(length / size))
            for (let i = 0; i < data.length; i++) {
                const end = Math.min(length, Math.floor((i + 1) * size))
                let sum = 0
                let n = 0
                for (let j = Math.floor(i * size); j < end; j += 2, n++) sum += Math.abs(c[j])
                data[i] = n ? sum / n : 0
            }
            return data
        }
        const left = envelope(0)
        return { left, right: this.music.numberOfChannels > 1 ? envelope(1) : left, perSec }
    }
    /** Plays a stretch of the raw song, as the cutting tool needs it. */
    audition(from: number, to: number, fade: number, onEnd: () => void) {
        const s = this.ctx.createBufferSource()
        const g = this.ctx.createGain()
        s.buffer = this.music!
        s.connect(g).connect(this.master)
        const t = this.ctx.currentTime + 0.03
        if (fade) {
            g.gain.setValueAtTime(0, t)
            g.gain.linearRampToValueAtTime(1, t + fade)
            g.gain.setValueAtTime(1, t + to - from - fade)
            g.gain.linearRampToValueAtTime(0, t + to - from)
        }
        s.start(t, from, to - from)
        s.onended = onEnd
        return { position: () => from + Math.max(0, this.ctx.currentTime - t - this.latency), stop: () => s.stop() }
    }
}

/** MP3 loops carry encoder padding at both ends, which would be heard as gaps. */
export const trimSilence = (ctx: BaseAudioContext, b: AudioBuffer) => {
    const c = b.getChannelData(0)
    let a = 0
    let z = c.length - 1
    while (a < z && Math.abs(c[a]) < 0.002) a++
    while (z > a && Math.abs(c[z]) < 0.002) z--
    if (z - a < 200) return b
    const out = ctx.createBuffer(b.numberOfChannels, z - a, b.sampleRate)
    for (let i = 0; i < b.numberOfChannels; i++) out.copyToChannel(b.getChannelData(i).subarray(a, z), i)
    return out
}
const beep = (ctx: BaseAudioContext, hz: number) => {
    const b = ctx.createBuffer(1, ctx.sampleRate * 0.05, ctx.sampleRate)
    const d = b.getChannelData(0)
    for (let i = 0; i < d.length; i++) d[i] = Math.sin((i / ctx.sampleRate) * hz * 2 * Math.PI) * (1 - i / d.length) * 0.5
    return b
}
