import { cutToMp3, PREVIEW_FADE } from '../audio/cut'
import { t } from '../i18n'
import { ofKind } from '../model/types'
import { download } from '../store/library'
import { settings } from '../store/settings'
import { TempoDetectError } from '../tempoDetect/types'
import type { Ask, Reply } from '../timing/analysis.worker'
import { fitBeat, hear } from '../timing/detect'
import * as T from '../timing/draft'
import { TimingPlayer } from '../timing/player'
import { clock, Grip, parseClock, Scene, SongView } from '../timing/songView'
import type { App } from './app'
import { ask as confirmAsk, button, h, icon, iconButton, toast } from './dom'
import { field, select, text, withSign } from './panels'
import { readNumber } from './parse'

type Tab = 'timing' | 'cut'
interface Step {
    draft: T.TimingDraft
    selected: number
}
const SPEEDS = [1, 0.75, 0.5, 0.25]

/** The song on a full page: tempo and offset against the sound, and cutting. */
export class SongEditor {
    private el = h('div', { className: 'song', role: 'dialog', aria: { modal: 'true', label: `${t('web_cut_tab')}/${t('web_timing')}` } })
    private view: SongView
    private player: TimingPlayer
    private worker = new Worker(new URL('../timing/analysis.worker.ts', import.meta.url), { type: 'module' })
    private listening?: AbortController

    private readonly original: T.TimingDraft
    private draft: T.TimingDraft
    private selected = 0
    private past: Step[] = []
    private future: Step[] = []
    /** Keep later sections in place in the song when a tempo changes. */
    private hold: boolean
    private snap = 1
    private range?: [number, number]
    private cut: [number, number]
    private shiftNotes: boolean
    private held?: Grip
    private taps: number[] = []
    private tapped?: Step
    private audition?: ReturnType<App['audio']['audition']>
    private frame = 0
    private dirty = true
    private message = ''

    private side = h('div', { className: 'side' })
    private readout = h('div', { className: 'readout' })
    private status = h('p', { className: 'hint' })
    private transport = h('div', { className: 'transport' })
    private undoBtn = iconButton('undo', t('undo'), () => this.step(this.past, this.future))
    private redoBtn = iconButton('redo', t('redo'), () => this.step(this.future, this.past))
    private applyBtn = button(t('web_apply'), () => this.apply(), 'primary')
    private tabs: HTMLElement
    private resizer = new ResizeObserver(() => {
        this.view.resize()
        this.dirty = true
    })

    constructor(private app: App, private tab: Tab, private onClose: () => void) {
        const { audio, editor, session } = app
        const music = audio.music!
        this.draft = this.original = T.fromScore(editor.score)
        this.hold = this.shiftNotes = false
        const notes = ofKind(editor.score, 'note').length
        this.hold = !notes
        this.shiftNotes = notes > 0
        const cut = session.cut ?? [0, Math.min(20, music.duration)]
        this.cut = [Math.min(cut[0], music.duration - 1), Math.min(cut[1], music.duration)]

        const [canvas, overview] = [h('canvas'), h('canvas')]
        this.view = new SongView(canvas, overview, music)
        this.player = new TimingPlayer(audio, (a, b) => T.lines(this.draft, a, b, 1).filter((l) => l.kind !== 'sub').map((l) => ({ time: l.time, strong: l.kind === 'bar' })), () => this.buildTransport())
        this.player.time = Math.min(music.duration, Math.max(0, audio.time - audio.offset))

        const tabButton = (id: Tab, label: string) => h('button', { type: 'button', data: { tab: id }, onclick: () => this.show(id) }, label)
        this.tabs = h('div', { className: 'switch' }, tabButton('timing', t('web_timing')), tabButton('cut', t('web_cut_tab')))
        this.el.append(
            h('header', {}, this.tabs, h('span', { className: 'grow' }), this.undoBtn, this.redoBtn, this.applyBtn, iconButton('close', t('web_close'), () => void this.close())),
            this.transport,
            h('div', { className: 'overview' }, overview),
            h('div', { className: 'wide' }, canvas),
            this.side,
        )
        this.pointers(canvas)
        this.scrub(overview)
        this.listen(music)
        document.body.append(this.el)
        this.resizer.observe(canvas)
        canvas.addEventListener('contextrestored', () => {
            this.view.resize()
            this.dirty = true
        })
        this.view.resize()
        this.view.scale = Math.max(this.view.width / 12, this.view.width / (music.duration + 1))
        this.view.scroll(this.player.time - this.view.width / this.view.scale / 4)
        addEventListener('keydown', this.key, true)
        this.selected = T.sectionAt(this.draft, this.player.time)
        this.show(tab)
        const loop = () => {
            this.tick()
            this.frame = requestAnimationFrame(loop)
        }
        loop()
    }
    private dispose() {
        cancelAnimationFrame(this.frame)
        removeEventListener('keydown', this.key, true)
        this.audition?.stop()
        this.player.dispose()
        this.worker.terminate()
        this.listening?.abort()
        this.resizer.disconnect()
        this.el.remove()
        this.onClose()
    }
    async close() {
        if (this.changed && !(await confirmAsk(t('web_timing_discard'), t('web_discard'), t('cancel')))) return
        this.dispose()
    }

    // ---- listening to the song --------------------------------------------

    private listen(music: AudioBuffer) {
        this.worker.onmessage = (e: MessageEvent<Reply>) => {
            const m = e.data
            this.dirty = true
            if ('bands' in m) this.view.addBands(m.from, m.bands)
            else this.view.hits = m.hits as Float32Array<ArrayBuffer>
        }
        const pcm = this.view.samples
        this.worker.postMessage({ pcm, rate: music.sampleRate } satisfies Ask, [pcm.buffer])
    }
    /** What the model hears, with progress in the status line. */
    private async hear() {
        if (this.listening) return
        this.listening = new AbortController()
        this.renderSide()
        try {
            return await hear(this.app.audio.music!, this.listening.signal, ({ phase, fraction }) => {
                const load = phase === 'fetch' && (fraction ?? 1) < 1
                this.say(t(load ? 'web_loading_detector' : 'web_listening') + (fraction === undefined || !(load || phase === 'infer') ? '' : ` ${Math.round(fraction * 100)}%`))
            })
        } catch (e) {
            if (e instanceof TempoDetectError && e.code === 'aborted') return
            this.say(t(e instanceof TempoDetectError && (e.code === 'offline' || e.code === 'fetchFailed') ? 'web_detector_offline' : 'web_detector_failed'))
        } finally {
            this.listening = undefined
            // Leaves the last message in place
            if (this.el.isConnected) this.renderSide()
        }
    }
    /** Tempos, offset and time signatures of the whole song. */
    private async detect() {
        const heard = await this.hear()
        if (!heard) return
        const next = heard.unsure ? undefined : T.fromParts(this.draft, heard.parts)
        if (!next) return this.say(t('web_no_beat'))
        this.commit(next, 0)
        this.say(next.sections.map((s) => +s.bpm.toFixed(2)).join(' → ') + ' BPM')
    }
    /** Refines the selected section around the tempo it has. */
    private async fit() {
        const heard = await this.hear()
        if (!heard) return
        const i = this.selected
        const base = this.draft
        const at = T.times(base)
        const { bpm } = base.sections[i]
        // A new chart's tempo says nothing about the song
        const untouched = !i && T.sameTiming(base, this.original) && !ofKind(this.app.editor.score, 'note').length
        const r = fitBeat(heard, Math.max(0, at[i]), Math.min(this.view.length, at[i + 1] ?? Infinity), untouched ? undefined : bpm)
        if (!r || r.bpm < T.MIN_BPM) return this.say(t('web_no_beat'))
        const period = 60 / r.bpm
        let next: T.TimingDraft | undefined = base
        // The first section may slide to meet the beat. Later ones keep the start they were given
        if (!i) {
            const off = (r.beat - at[0]) / period
            next = T.setTime(next, 0, at[0] + (off - Math.round(off)) * period, this.hold)
        }
        next = next && T.setBpm(next, i, r.bpm, this.hold)
        const moved = next && (Math.abs(r.bpm - bpm) > 0.0005 || Math.abs(next.offset - base.offset) > 0.0005)
        if (moved && !this.commit(next, i)) return
        this.say(!r.steady ? t('web_unsteady') : moved ? `${+bpm.toFixed(3)} → ${+r.bpm.toFixed(3)} BPM` : t('web_fits'))
    }

    // ---- the draft ----------------------------------------------------------

    private get changed() {
        return !T.sameTiming(this.original, this.draft)
    }
    /** Shows an edit that is still going on. */
    private preview(next: T.TimingDraft | undefined) {
        if (next) this.draft = next
        this.dirty = true
        this.values()
    }
    private commit(next: T.TimingDraft | undefined, selected = this.selected, from: Step = { draft: this.draft, selected: this.selected }) {
        this.dirty = true
        if (!next) {
            this.draft = from.draft
            this.say(t('web_no_room'))
            return false
        }
        const same = T.sameTiming(from.draft, next)
        this.draft = next
        this.selected = Math.min(selected, next.sections.length - 1)
        if (!same) {
            this.past.push(from)
            this.future = []
        }
        this.message = ''
        this.renderSide()
        return !same
    }
    private step(from: Step[], to: Step[]) {
        const s = from.pop()
        if (!s) return
        to.push({ draft: this.draft, selected: this.selected })
        this.draft = s.draft
        this.selected = s.selected
        this.dirty = true
        this.renderSide()
    }
    private apply() {
        const next = this.draft
        if (this.changed) this.app.editor.edit('Timing', (d) => T.applyTiming(next, d))
        this.dispose()
        toast(t('web_timing_applied'))
    }
    private say(text: string) {
        this.message = text
        this.values()
    }

    // ---- the page -------------------------------------------------------------

    show(tab: Tab) {
        this.tab = this.app.songTab = tab
        this.audition?.stop()
        this.player.stop()
        this.player.loop = undefined
        this.range = undefined
        for (const b of this.tabs.children) b.classList.toggle('on', (b as HTMLElement).dataset.tab === tab)
        for (const b of [this.undoBtn, this.redoBtn, this.applyBtn]) b.hidden = tab === 'cut'
        this.el.classList.toggle('cutting', tab === 'cut')
        this.buildTransport()
        this.renderSide()
    }
    private toggle(label: Node | string, on: boolean, click: () => void, title: string) {
        return h('button', { type: 'button', className: 'btn chip' + (on ? ' on' : ''), title, onclick: click, aria: { pressed: String(on) } }, label)
    }
    private buildTransport() {
        const { player } = this
        const after = (fn: () => void) => () => {
            fn()
            player.restart()
            this.dirty = true
            this.buildTransport()
        }
        const playing = player.playing || !!this.audition
        this.transport.replaceChildren(
            h('button', { type: 'button', className: 'btn play', aria: { label: t('toggle_playback') }, onclick: () => this.togglePlay() }, icon(playing ? 'pause' : 'play')),
            this.toggle(icon('metronome'), player.clicks, after(() => (player.clicks = !player.clicks)), t('metronome')),
            this.toggle(t('web_loop'), !!player.loop, after(() => this.toggleLoop()), t('web_loop')),
            select(SPEEDS.map((v) => [v, v + '×'] as const), player.rate, (v) => after(() => (player.rate = v))()),
            select(
                [[0, t('web_snap_off')], ...[1, 2, 3, 4, 6, 8].map((n): [number, string] => [n, '1/' + n * 4]), [-1, t('web_snap_hits')]] as [number, string][],
                this.snap, (v) => ((this.snap = v), (this.dirty = true)),
            ),
            iconButton('minus', t('zoom') + ' −', () => this.zoom(1 / 1.5)),
            iconButton('plus', t('zoom') + ' +', () => this.zoom(1.5)),
            this.readout,
        )
    }
    private zoom(by: number) {
        const x = this.view.x(this.player.time)
        this.view.zoom(this.view.scale * by, x > 0 && x < this.view.width ? x : undefined)
        this.dirty = true
    }
    private togglePlay() {
        if (this.audition) return this.audition.stop()
        if (this.player.playing) this.player.stop()
        else void this.player.play().then(() => this.buildTransport())
    }
    private toggleLoop() {
        const { player } = this
        if (player.loop) return void (player.loop = this.range = undefined)
        if (this.tab === 'cut') player.loop = [...this.cut]
        else {
            const bar = T.barAt(this.draft, Math.max(0, T.toBeat(this.draft, player.time)))
            const end = T.barAt(this.draft, bar.end).end
            const [a, b] = [bar.start, end].map((x) => Math.min(this.view.length, Math.max(0, T.toTime(this.draft, x))))
            if (b - a > 0.05) player.loop = this.range = [a, b]
        }
    }

    /** Fields that change while something is dragged. */
    private values = () => {}
    private renderSide() {
        this.undoBtn.disabled = !this.past.length
        this.redoBtn.disabled = !this.future.length
        this.side.replaceChildren(...(this.tab === 'timing' ? this.timingSide() : this.cutSide()))
        this.values()
        this.dirty = true
    }
    private timingSide(): Node[] {
        const { sections } = this.draft
        const i = Math.min(this.selected, sections.length - 1)
        this.selected = i
        const num = (get: () => number, set: (v: number) => T.TimingDraft | undefined, digits = 3) => {
            const el = h('input', { type: 'text', inputMode: 'decimal' })
            let shown = ''
            el.onchange = el.onblur = () => {
                if (el.value === shown) return
                const v = readNumber(el.value)
                if (!Number.isFinite(v) || !this.commit(set(v))) this.values()
            }
            el.onkeydown = (e) => e.key === 'Enter' && el.blur()
            return { el, show: () => document.activeElement !== el && (el.value = shown = String(+get().toFixed(digits))) }
        }
        const time = () => T.times(this.draft)[i]
        const bpm = num(() => this.draft.sections[i].bpm, (v) => T.setBpm(this.draft, i, v, this.hold))
        // Same sign and name as in the chart's properties
        const offset = num(() => -this.draft.offset * 1000 || 0, (v) => ({ ...this.draft, offset: -v / 1000 }))
        const start = h('input', { type: 'text', inputMode: 'text' })
        start.onchange = () => {
            const v = parseClock(start.value)
            if (v === undefined || !this.commit(T.setTime(this.draft, i, v, this.hold))) this.values()
        }
        const beat = num(() => this.draft.sections[i].beat, (v) => T.setBeat(this.draft, i, v, this.hold), 4)
        const onBar = T.startsBar(this.draft, i)
        const { sig } = T.barAt(this.draft, sections[i].beat)
        const meter = h('input', { type: 'text', value: `${sig.num}/${sig.den}`, disabled: !onBar, title: onBar ? '' : t('web_meter_bar') })
        meter.onchange = () => {
            const m = /^\s*(\d+)\s*(?:\/\s*(\d+))?\s*$/.exec(meter.value)
            if (!m || !this.commit(T.setMeter(this.draft, i, +m[1], +(m[2] ?? 4)))) this.renderSide()
        }
        const nudge = (ms: number) => button((ms > 0 ? '+' : '−') + Math.abs(ms), () => this.nudge(ms))
        const list = h('div', { className: 'list sections' }, ...sections.map((s, j) => {
            const row = h('button', { type: 'button', className: 'item' + (j === i ? ' on' : ''), onclick: () => this.select(j, true) },
                h('span', { className: 'main' }, String(j + 1)), h('small', {}, ''), h('b', {}, ''))
            return row
        }))
        const lock = h('div', { className: 'switch' }, ...[true, false].map((v) =>
            h('button', { type: 'button', className: this.hold === v ? 'on' : '', onclick: () => ((this.hold = v), this.renderSide()) }, t(v ? 'web_hold_time' : 'web_hold_beat'))))
        const quiet = (b: HTMLButtonElement, off: boolean) => ((b.disabled = off), b)

        this.values = () => {
            for (const f of [bpm, offset, beat]) f.show()
            if (document.activeElement !== start) start.value = clock(time(), 3)
            const at = T.times(this.draft)
            ;[...list.children].forEach((row, j) => {
                row.children[1].textContent = clock(at[j], 3)
                row.children[2].textContent = String(+this.draft.sections[j].bpm.toFixed(3))
            })
            const { count, most } = this.held ? { count: 0, most: 0 } : T.drift(this.app.editor.score, this.original, this.draft)
            const shift = count ? t('web_notes_shift').replace('%n', String(count)).replace('%s', most < 1 ? Math.round(most * 1000) + ' ms' : most.toFixed(2) + ' s') : ''
            this.status.textContent = [this.message, shift].filter(Boolean).join('\n') || t('web_timing_hint')
            this.status.classList.toggle('warn', !!shift)
        }
        return [
            h('div', { className: 'tools' },
                quiet(button(t('web_detect'), () => void this.detect(), this.listening ? '' : 'primary'), !!this.listening),
                quiet(button(t('web_fit'), () => void this.fit()), !!this.listening),
                button(t('web_tap'), () => undefined, 'tap')),
            this.status,
            h('div', { className: 'pair' }, field(t('bpm'), bpm.el), field(t('time_signature'), meter)),
            i ? h('div', { className: 'pair' }, field(t('web_starts_at'), start), field(t('beat'), beat.el)) : field(t('music_offset') + ' (ms)', withSign(offset.el)),
            h('div', { className: 'nudges' }, h('span', {}, i ? t('web_nudge_section') : t('web_nudge_song')), nudge(-10), nudge(-1), nudge(1), nudge(10), h('span', {}, 'ms')),
            h('div', { className: 'tools' }, button(t('web_bar_here'), () => this.commit(T.barHere(this.draft, this.player.time, this.hold), T.sectionAt(this.draft, this.player.time))),
                button('BPM ÷2', () => this.commit(T.setBpm(this.draft, i, this.draft.sections[i].bpm / 2, this.hold))),
                button('BPM ×2', () => this.commit(T.setBpm(this.draft, i, this.draft.sections[i].bpm * 2, this.hold)))),
            h('div', { className: 'row between' }, h('h3', {}, t('web_sections')), button(t('web_add_here'), () => this.add())),
            list,
            i ? button(t('web_remove_section'), () => this.commit(T.removeSection(this.draft, i, this.hold), i - 1)) : '',
            sections.length > 1 ? field(t('web_hold_later'), lock) : '',
        ].filter((n): n is Exclude<typeof n, string> => n !== '').map((n) => this.wireTap(n))
    }
    /** Tapping counts from the press, not from the click that follows it. */
    private wireTap(n: HTMLElement) {
        const b = n.querySelector<HTMLButtonElement>('.tap')
        if (b) {
            b.onpointerdown = (e) => {
                e.preventDefault()
                this.tap(e.timeStamp / 1000)
            }
            b.onkeydown = (e) => e.key === 'Enter' && !e.repeat && this.tap(e.timeStamp / 1000)
        }
        return n
    }
    private select(i: number, go = false) {
        this.selected = i
        if (go) {
            this.player.time = T.times(this.draft)[i]
            this.reveal()
            this.buildTransport()
        }
        this.renderSide()
    }
    private add() {
        const beat = T.toBeat(this.draft, this.player.time)
        const at = this.snap > 0 ? T.snapBeat(this.draft, beat, this.snap) : beat
        this.commit(T.addSection(this.draft, at), T.sectionAtBeat(this.draft, at) + 1)
    }
    private nudge(ms: number) {
        const i = this.selected
        const next = T.setTime(this.draft, i, T.times(this.draft)[i] + ms / 1000, this.hold)
        this.commit(next)
    }
    private tap(now: number) {
        const { taps } = this
        if (!this.tapped || now - (taps[taps.length - 1] ?? 0) > 2.5) {
            taps.length = 0
            this.tapped = { draft: this.draft, selected: this.selected }
        }
        taps.push(now)
        if (taps.length > 32) taps.shift()
        const real = T.tapTempo(taps)
        if (!real) return this.say(t('web_keep_tapping'))
        // Taps follow what is heard, which may be slowed down
        const bpm = this.player.playing ? Math.round((real / this.player.rate) * 10) / 10 : real
        const from = this.tapped
        const next = T.setBpm(from.draft, from.selected, bpm, this.hold)
        if (!next) return
        // The whole run of taps is one step to undo
        if (this.past[this.past.length - 1] === from) {
            this.draft = next
            this.dirty = true
        } else this.commit(next, from.selected, from)
        this.say(`${bpm} BPM (${taps.length})`)
    }

    private cutSide(): Node[] {
        const { app, cut } = this
        const { music } = app.audio
        const input = (get: () => number, set: (v: number) => void) => {
            const el = text('', () => {
                const v = parseClock(el.value)
                if (v !== undefined) set(v)
                this.values()
            })
            return { el, show: () => document.activeElement !== el && (el.value = clock(get(), 3)) }
        }
        const from = input(() => cut[0], (v) => this.setCut(v, cut[1]))
        const to = input(() => cut[1], (v) => this.setCut(cut[0], v))
        const length = input(() => cut[1] - cut[0], (v) => this.setCut(cut[0], cut[0] + v))
        this.values = () => [from, to, length].forEach((f) => f.show())
        const here = (label: string, i: 0 | 1) => button(label, () => this.setCut(i ? cut[0] : this.player.time, i ? this.player.time : cut[1]))
        const progress = h('progress', { max: 1, value: 0, hidden: true })
        const run = async (fade: number, done: (b: Blob) => void | Promise<void>) => {
            progress.hidden = false
            const buttons = [...this.side.querySelectorAll('button')]
            for (const b of buttons) b.disabled = true
            try {
                await done(await cutToMp3(music!, cut[0], cut[1], fade, settings.mp3Kbps, (p) => (progress.value = p)))
            } catch (e) {
                toast(String((e as Error).message), true)
            }
            progress.hidden = true
            for (const b of buttons) b.disabled = false
        }
        const base = (app.session.musicName ?? 'song').replace(/\.\w+$/, '')
        const shift = h('input', { type: 'checkbox', checked: this.shiftNotes })
        shift.onchange = () => (this.shiftNotes = shift.checked)
        const swap = async () => {
            if (this.changed) return toast(t('web_timing_first'), true)
            if (!(await confirmAsk(t(this.shiftNotes ? 'web_use_cut_shift' : 'web_use_cut_ask'), t('web_replace'), t('cancel')))) return
            const [move, at] = [this.shiftNotes, cut[0]]
            await run(0, async (b) => {
                this.dispose()
                await app.replaceSong(b, `${base} (cut).mp3`, move ? at * 1000 : 0)
            })
        }
        return [
            h('p', { className: 'hint' }, t('web_cut_hint')),
            h('div', { className: 'pair' }, field(t('web_from'), from.el), field(t('web_to'), to.el)),
            field(t('web_length'), length.el),
            h('div', { className: 'tools' }, here(t('web_from_here'), 0), here(t('web_to_here'), 1), button(t('web_listen'), () => this.tryCut())),
            h('h3', {}, t('web_preview_file')),
            h('p', { className: 'hint' }, t('web_fades')),
            field(t('web_preview_audio_hint'), select([128, 160, 192, 256, 320].map((k) => [k, k + ' kbps'] as const), settings.mp3Kbps, (v) => (settings.mp3Kbps = v))),
            button(t('web_download_preview'), () => void run(PREVIEW_FADE, (b) => download(b, `${base} (preview).mp3`)), 'primary'),
            h('h3', {}, t('web_song_file')),
            h('label', { className: 'field check' }, h('span', {}, t('web_shift_notes')), shift),
            button(t('web_use_cut'), () => void swap()),
            app.session.originalId ? button(t('web_original_song'), () => {
                if (this.changed) return toast(t('web_timing_first'), true)
                this.dispose()
                void app.restoreSong()
            }) : '',
            progress,
        ].filter((n): n is Exclude<typeof n, string> => n !== '')
    }
    private setCut(a: number, b: number) {
        const { length } = this.view
        a = Math.min(Math.max(0, a), length - 1)
        this.cut[0] = a
        this.cut[1] = Math.min(length, Math.max(a + 1, b))
        this.app.session.cut = [...this.cut]
        this.app.touchSession()
        if (this.player.loop) this.player.loop = [...this.cut]
        this.dirty = true
        this.values()
    }
    /** The cut as the preview will sound, fades included. */
    private tryCut() {
        if (this.audition) return this.audition.stop()
        this.player.stop()
        void this.app.audio.unlock().then(() => {
            this.audition = this.app.audio.audition(this.cut[0], this.cut[1], PREVIEW_FADE, () => {
                this.audition = undefined
                this.dirty = true
                this.buildTransport()
            })
            this.buildTransport()
        })
    }

    // ---- drawing ----------------------------------------------------------------

    private scene(): Scene {
        return {
            draft: this.draft, selected: this.selected, timing: this.tab === 'timing', division: Math.max(1, this.snap),
            range: this.tab === 'cut' ? this.cut : this.range, time: this.audition?.position() ?? this.player.time, held: this.held,
        }
    }
    private shown = -1
    private tick() {
        const now = this.audition?.position() ?? this.player.time
        const moving = this.player.playing || !!this.audition
        // Turns the page when the playhead reaches the end of it, unless a finger is on the song
        if (moving && !this.fingers.size && now !== this.shown) {
            const x = this.view.x(now)
            const was = this.view.x(this.shown)
            if (x > this.view.width * 0.92 && was <= this.view.width && was >= 0) this.view.scroll(now - (this.view.width * 0.1) / this.view.scale)
            else if (x < 0 && was >= 0) this.view.scroll(now - (this.view.width * 0.1) / this.view.scale)
        }
        if (!this.dirty && now === this.shown) return
        this.shown = now
        this.dirty = false
        this.view.draw(this.scene())
        const beat = T.toBeat(this.draft, now)
        const bar = T.barAt(this.draft, Math.max(0, beat))
        this.readout.textContent = `${clock(now, 3)}  ${t('measure')} ${bar.measure}${beat < 0 ? '' : ' : ' + (beat - bar.start).toFixed(2)}`
    }
    private reveal() {
        const x = this.view.x(this.player.time)
        if (x < 10 || x > this.view.width - 10) this.view.scroll(this.player.time - this.view.width / this.view.scale / 3)
        this.dirty = true
    }

    // ---- fingers, mouse and keys ----------------------------------------------------

    private fingers = new Map<number, { x: number; y: number }>()
    private snapTime(time: number, reach: number, bars = true) {
        if (this.snap < 0) {
            let best = time
            let near = reach
            for (const v of this.view.hits) if (Math.abs(v - time) < near) [best, near] = [v, Math.abs(v - time)]
            return best
        }
        if (!this.snap || !bars) return time
        const beat = T.toBeat(this.draft, time)
        if (beat < 0) return time
        const v = T.toTime(this.draft, T.snapBeat(this.draft, beat, this.snap))
        return Math.abs(v - time) < reach ? v : time
    }
    private pointers(c: HTMLCanvasElement) {
        let start = { x: 0, y: 0, at: 0, time: 0 }
        let moved = false
        let grip: Grip | undefined
        let base: Step | undefined
        let pinch: { gap: number; scale: number; time: number } | undefined
        const point = (e: PointerEvent | WheelEvent) => {
            const r = c.getBoundingClientRect()
            return { x: e.clientX - r.left, y: e.clientY - r.top }
        }
        const drop = () => {
            if (base) this.draft = base.draft
            this.held = grip = base = undefined
            this.values()
            this.dirty = true
        }
        c.oncontextmenu = (e) => e.preventDefault()
        // Keeps Chrome from moving touches near the edge to a button next door
        c.onclick = () => {}
        c.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false })
        c.onpointerdown = (e) => {
            if (e.button) return
            ;(document.activeElement as HTMLElement | null)?.blur?.()
            c.setPointerCapture(e.pointerId)
            const p = point(e)
            this.fingers.set(e.pointerId, p)
            if (this.fingers.size === 2) {
                drop()
                moved = true
                const [a, b] = [...this.fingers.values()]
                pinch = { gap: Math.max(24, Math.abs(a.x - b.x)), scale: this.view.scale, time: this.view.at((a.x + b.x) / 2) }
                return
            }
            moved = false
            grip = this.view.hit(this.scene(), p.x, p.y, e.pointerType !== 'mouse')
            start = { ...p, at: this.view.start, time: this.view.at(p.x) }
            if (!grip) return
            this.message = ''
            this.held = grip
            if (grip.kind !== 'edge') {
                base = { draft: this.draft, selected: this.selected }
                this.selected = grip.index
                this.renderSide()
            }
            this.dirty = true
        }
        c.onpointermove = (e) => {
            const p = point(e)
            if (!this.fingers.has(e.pointerId)) {
                const g = this.view.hit(this.scene(), p.x, p.y, false)
                c.style.cursor = g ? 'ew-resize' : 'default'
                return
            }
            this.fingers.set(e.pointerId, p)
            if (pinch) {
                if (this.fingers.size < 2) return
                const [a, b] = [...this.fingers.values()]
                this.view.zoom((pinch.scale * Math.max(24, Math.abs(a.x - b.x))) / pinch.gap, (a.x + b.x) / 2, pinch.time)
                this.dirty = true
                return
            }
            if (!moved && Math.hypot(p.x - start.x, p.y - start.y) < (e.pointerType === 'mouse' ? 3 : 7)) return
            moved = true
            if (!grip) {
                this.view.scroll(start.at - (p.x - start.x) / this.view.scale)
                this.dirty = true
                return
            }
            const reach = (e.altKey ? 0 : e.pointerType === 'mouse' ? 6 : 10) / this.view.scale
            const time = grip.time + (p.x - start.x) / this.view.scale
            if (grip.kind === 'edge') {
                const v = this.snapTime(time, reach)
                this.setCut(grip.index ? this.cut[0] : Math.min(v, this.cut[1] - 1), grip.index ? v : this.cut[1])
            } else if (base) this.preview(this.dragged(base.draft, grip, time, reach))
        }
        const up = (e: PointerEvent, cancelled = false) => {
            if (!this.fingers.delete(e.pointerId)) return
            if (pinch) {
                if (!this.fingers.size) pinch = undefined
                return
            }
            if (cancelled) return drop()
            this.held = undefined
            if (grip) {
                if (base && moved) this.commit(this.draft, grip.index, base)
                grip = base = undefined
                this.values()
                this.dirty = true
                return
            }
            if (moved) return
            const flag = this.view.flagAt(this.scene(), start.x, start.y)
            if (flag !== undefined) return this.select(flag, false)
            this.player.time = this.snapTime(start.time, 12 / this.view.scale)
            if (this.tab === 'timing') {
                const i = T.sectionAt(this.draft, this.player.time)
                if (i !== this.selected) this.select(i)
            }
            this.dirty = true
        }
        c.onpointerup = (e) => up(e)
        c.onpointercancel = (e) => up(e, true)
        c.addEventListener('wheel', (e) => {
            e.preventDefault()
            const delta = (e.deltaY || e.deltaX) * (e.deltaMode === 1 ? 24 : 1)
            if (e.ctrlKey || e.metaKey) this.view.zoom(this.view.scale * Math.exp(-delta / 300), point(e).x)
            else this.view.scroll(this.view.start + delta / this.view.scale)
            this.dirty = true
        }, { passive: false })
    }
    private dragged(base: T.TimingDraft, grip: Grip, time: number, reach: number) {
        const i = grip.index
        if (grip.kind === 'bar') return T.dragBar(base, i, grip.beat, this.snapTime(time, reach, false), this.hold)
        if (!i || this.snap < 0) return T.setTime(base, i, this.snapTime(time, reach, false), this.hold)
        // A later section slides along the grid of the one before it
        const p = base.sections[i - 1]
        let beat = p.beat + ((time - T.times(base)[i - 1]) * p.bpm) / 60
        if (this.snap && reach) beat = T.snapBeat({ ...base, sections: base.sections.slice(0, i) }, beat, this.snap)
        return T.setBeat(base, i, beat, this.hold)
    }
    private scrub(o: HTMLCanvasElement) {
        const go = (e: PointerEvent) => {
            const time = (e.offsetX / o.clientWidth) * this.view.length
            this.view.scroll(time - this.view.width / this.view.scale / 2)
            this.dirty = true
        }
        o.onpointerdown = (e) => {
            o.setPointerCapture(e.pointerId)
            o.onpointermove = go
            go(e)
        }
        o.onpointerup = o.onpointercancel = () => (o.onpointermove = null)
    }
    private key = (e: KeyboardEvent) => {
        if (document.querySelector('dialog[open]')) return
        // Nothing behind this page may react
        e.stopPropagation()
        const target = e.target as HTMLElement
        if (/INPUT|SELECT/.test(target.tagName) && (target as HTMLInputElement).type !== 'checkbox') return
        const ctrl = e.ctrlKey || e.metaKey
        const timing = this.tab === 'timing'
        const map: Record<string, () => void> = {
            Space: () => this.togglePlay(),
            Escape: () => void this.close(),
            ArrowLeft: () => this.go(-1), ArrowRight: () => this.go(1),
            KeyL: () => (this.toggleLoop(), this.player.restart(), this.buildTransport()),
            ...(timing && {
                KeyT: () => !e.repeat && this.tap(e.timeStamp / 1000),
                Comma: () => this.nudge(e.shiftKey ? -10 : -1), Period: () => this.nudge(e.shiftKey ? 10 : 1),
                KeyA: () => this.add(),
                Delete: () => this.selected && this.commit(T.removeSection(this.draft, this.selected, this.hold), this.selected - 1),
            }),
        }
        const action = ctrl
            ? timing && (e.code === 'KeyZ' ? () => (e.shiftKey ? this.step(this.future, this.past) : this.step(this.past, this.future)) : e.code === 'KeyY' ? () => this.step(this.future, this.past) : undefined)
            : map[e.code]
        if (!action) return
        e.preventDefault()
        action()
    }
    /** One grid step, or one hit when snapping to those. */
    private go(way: 1 | -1) {
        const now = this.player.time
        if (this.snap < 0) {
            const list = way > 0 ? this.view.hits : this.view.hits.slice().reverse()
            this.player.time = list.find((v) => (v - now) * way > 0.002) ?? now
        } else {
            const n = this.snap || 1
            const beat = T.toBeat(this.draft, now)
            this.player.time = T.toTime(this.draft, Math.max(0, T.snapBeat(this.draft, beat + way / n, n)))
        }
        this.reveal()
    }
}
