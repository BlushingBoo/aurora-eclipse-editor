import { delayFromTaps, LEAST, MOST, PERIOD } from '../audio/delay'
import { t } from '../i18n'
import { settings } from '../store/settings'
import type { App } from './app'
import { button, h } from './dom'
import { field, slider } from './panels'

/** The first taps only find into the beat. */
const [WARMUP, TAPS] = [2, 8]

export const delaySlider = (changed?: () => void) =>
    slider(settings.soundDelay, LEAST * 1000, MOST * 1000, 10, (v) => {
        settings.soundDelay = v
        settings.delayPicture = true
        changed?.()
    }, (v) => (v / 1000).toFixed(2) + ' s', 0)

/** Steady clicks to tap along to, and a dot that shows whether the picture fits what is heard. */
export const openSoundDelay = async (app: App, onClose: () => void) => {
    const { audio } = app
    app.pause()
    audio.hush()
    settings.delayPicture = true
    const said = h('p', { className: 'hint', role: 'status' }, t('web_delay_tap_hint'))
    const dot = h('i')
    const row = h('div')
    const draw = () => row.replaceChildren(field(t('web_sound_delay'), delaySlider()))
    draw()

    let late: number[] = []
    let taps = 0
    let from = 0
    const tap = (e: Event) => {
        if (!from) return
        const { ctx } = audio
        // The page may only hear about a tap a little after it happened
        const at = ctx.currentTime - Math.max(0, performance.now() - e.timeStamp) / 1000
        if (++taps <= WARMUP) return
        late.push(at - from - audio.reported)
        said.textContent = `${late.length} / ${TAPS}`
        if (late.length < TAPS) return
        const found = delayFromTaps(late)
        late = []
        taps = 0
        if (found === undefined) return void (said.textContent = t('web_delay_uneven'))
        settings.soundDelay = found
        draw()
        said.textContent = t('web_delay_found')
    }
    const pad = button(t('web_tap'), () => {}, 'primary tap-pad')
    pad.onpointerdown = (e) => void (e.button || tap(e))
    pad.onkeydown = (e) => {
        if ((e.key !== ' ' && e.key !== 'Enter') || e.repeat) return
        e.preventDefault()
        tap(e)
    }
    pad.oncontextmenu = (e) => e.preventDefault()

    const out = audio.ctx.createGain()
    out.connect(audio.master)
    let next = 0
    let frame = 0
    const step = () => {
        frame = requestAnimationFrame(step)
        const { ctx } = audio
        // After a long pause of the page the missed clicks are left out
        if (next < ctx.currentTime) next += Math.ceil((ctx.currentTime - next) / PERIOD) * PERIOD
        for (; next < ctx.currentTime + 0.4; next += PERIOD) {
            const s = ctx.createBufferSource()
            s.buffer = audio.sample('strong') ?? null
            s.connect(out)
            s.start(next)
        }
        // It swings from side to side and is in the middle, lit up, when a click is heard
        const beats = (ctx.currentTime - audio.latency - from) / PERIOD
        const off = beats - Math.round(beats)
        dot.style.left = 50 + 48 * Math.sin(Math.PI * beats) + '%'
        dot.classList.toggle('on', off >= 0 && off < 0.14)
    }
    const close = () => {
        cancelAnimationFrame(frame)
        out.disconnect()
        d.close()
        d.remove()
        onClose()
    }
    const d = h('dialog', { className: 'ask sound-delay', aria: { label: t('web_delay_title') }, oncancel: close },
        h('h2', {}, t('web_delay_title')), said, pad,
        h('div', { className: 'swing' }, dot), h('p', { className: 'hint' }, t('web_delay_check')), row,
        h('div', { className: 'row end' }, button(t('web_close'), close, 'primary')))
    document.body.append(d)
    d.showModal()
    pad.focus()
    await audio.unlock()
    if (!d.isConnected) return
    from = next = audio.ctx.currentTime + 0.3
    step()
}
