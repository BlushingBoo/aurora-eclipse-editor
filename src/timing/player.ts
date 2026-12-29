import type { AudioEngine } from '../audio/engine'
import { settings } from '../store/settings'

const AHEAD = 0.16

/** Plays the song on its own clock, with clicks that follow the grid as it is being changed. */
export class TimingPlayer {
    playing = false
    clicks = true
    rate = 1
    loop?: [number, number]
    private at = 0
    private from = 0
    private started = 0
    private done = 0
    private timer = 0
    private source?: AudioBufferSourceNode
    private live = new Set<AudioBufferSourceNode>()
    private gain: GainNode

    constructor(
        private audio: AudioEngine,
        /** Clicks from one song time up to another. */
        private beats: (from: number, to: number) => { time: number; strong: boolean }[],
        private onStop: () => void,
    ) {
        this.gain = audio.ctx.createGain()
        this.gain.connect(audio.master)
    }
    private get length() {
        return this.audio.music?.duration ?? 0
    }
    /** Song time without the jumps of the loop. */
    private unrolled(ctxTime: number) {
        return Math.max(this.from, this.from + (ctxTime - this.started) * this.rate)
    }
    private fold(t: number) {
        const [a, b] = this.active ?? [0, 0]
        return this.active && t >= b ? a + ((t - a) % (b - a)) : t
    }
    /** The loop in force since playback began. */
    private active?: [number, number]

    get time() {
        if (!this.playing) return this.at
        const { ctx } = this.audio
        return this.fold(this.unrolled(ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0)))
    }
    set time(t: number) {
        t = Math.min(this.length, Math.max(0, t))
        this.at = t
        if (this.playing) void this.play(t)
    }
    async play(from = this.at) {
        const { audio } = this
        await audio.unlock()
        if (!audio.music) return
        this.halt()
        if (this.loop && (from < this.loop[0] || from >= this.loop[1] - 0.02)) from = this.loop[0]
        else if (from >= this.length - 0.02) from = 0
        this.active = this.loop && [...this.loop]
        this.from = this.done = this.at = from
        this.started = audio.ctx.currentTime + 0.05
        this.playing = true
        this.gain.gain.value = settings.volMetronome
        const s = audio.ctx.createBufferSource()
        s.buffer = audio.music
        s.playbackRate.value = this.rate
        if (this.active) [s.loop, s.loopStart, s.loopEnd] = [true, ...this.active]
        s.connect(audio.musicGain)
        s.start(this.started, from)
        s.onended = () => this.source === s && this.stop(true)
        this.source = s
        this.timer = window.setInterval(() => this.schedule(), 40)
        this.schedule()
    }
    /** Picks up a new loop or speed without losing the place. */
    restart() {
        if (this.playing) void this.play(this.time)
    }
    stop(ended = false) {
        if (!this.playing) return
        this.at = ended ? this.length : this.time
        this.halt()
        this.onStop()
    }
    private halt() {
        this.playing = false
        clearInterval(this.timer)
        const s = this.source
        this.source = undefined
        for (const x of [s, ...this.live])
            try {
                x?.stop()
            } catch {
                // never started
            }
        this.live.clear()
    }
    private schedule() {
        const { ctx } = this.audio
        const until = this.unrolled(ctx.currentTime + AHEAD)
        while (this.done < until - 1e-6) {
            const a = this.fold(this.done)
            const span = Math.min(until - this.done, (this.active ? this.active[1] : Infinity) - a)
            if (!(span > 1e-9)) break
            if (this.clicks)
                for (const c of this.beats(a, a + span)) {
                    const buffer = this.audio.sample(c.strong ? 'strong' : 'weak')
                    if (!buffer) continue
                    const s = ctx.createBufferSource()
                    s.buffer = buffer
                    s.connect(this.gain)
                    s.start(Math.max(ctx.currentTime, this.started + (this.done + c.time - a - this.from) / this.rate))
                    s.onended = () => this.live.delete(s)
                    this.live.add(s)
                }
            this.done += span
        }
    }
    dispose() {
        this.halt()
        this.gain.disconnect()
    }
}
