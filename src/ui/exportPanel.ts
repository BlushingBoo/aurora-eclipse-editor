import { colorField } from './color'
import { t } from '../i18n'
import { levelName, stats } from '../model/stats'
import type { Score } from '../model/types'
import { TIERS } from '../preview/starsIntro'
import { canEncode, drawIntro, exportVideo, VideoOptions } from '../preview/video'
import { download } from '../store/library'
import type { App } from './app'
import { button, h, iconButton, pickFile, toast } from './dom'
import { check, field, number, select, slider, text, withSign } from './panels'

let options: VideoOptions | undefined
let backgroundName = ''
let coverName = ''

/** The chart that the slide's texts are for. */
let chartName: string | undefined
/** What a downloaded level put on the slide. */
let preset: { credits: string; cover?: ImageBitmap } | undefined

const setup = (name: string) => {
    const o = (options ??= {
        height: 720, fps: 60, codec: 'avc', music: true, sounds: true, delay: 0, from: 0, to: 0, fadeOut: 1, waypoints: false,
        videoOffset: 0, videoSync: true,
        intro: { on: false, style: 'stars', title: '', credits: '', tier: 'Expert', level: '', seconds: 3, accent: '#4a94ff' },
    })
    if (name !== chartName) {
        // Another chart starts over with its own title, level and length, as in MMW4A. The rest is the user's, unless a level brought it
        const { intro } = o
        ;[intro.title, intro.level] = [name, '']
        if (preset) {
            if (intro.credits === preset.credits) intro.credits = ''
            if (intro.cover === preset.cover) [intro.cover, coverName] = [undefined, '']
            preset = undefined
        }
        chartName = name
        o.from = o.to = 0
    }
    return o
}
/** Fills the intro slide from a downloaded level, which was opened as the chart `name`. */
export const presetIntro = async (name: string, from: { title: string; credits: string; level: string; cover?: Blob }) => {
    const { intro } = setup(name)
    let cover: ImageBitmap | undefined
    try {
        cover = from.cover && (await createImageBitmap(from.cover))
    } catch {
        // Not a picture this browser knows
    }
    Object.assign(intro, { title: from.title, credits: from.credits, level: from.level, cover })
    preset = { credits: from.credits, cover }
    coverName = cover ? from.title : ''
}

export const exportPanel = (app: App): Node[] => {
    const name = app.editor.fileName.replace(/\.gz$/, '')
    const o = setup(name)
    if (!o.to || o.to > app.audio.duration) o.to = +app.audio.duration.toFixed(2)
    const progress = h('progress', { max: 1, value: 0, hidden: true })
    const status = h('p', { className: 'hint' })
    let counted: Score | undefined
    let estimate = ''
    const level = text(o.intro.level, (v) => (o.intro.level = v))
    /** The slide as it will be: without a level of its own it shows the estimated one, and a dash stands for none. */
    const intro = () => {
        const { score, timing } = app.editor
        if (counted !== score) {
            counted = score
            const s = stats(score, timing)
            level.placeholder = estimate = s.combo ? levelName(s.difficulty) : ''
        }
        const own = o.intro.level.trim()
        return { ...o.intro, level: own === '-' ? '' : own || estimate }
    }
    intro()
    const background = () => o.background ?? app.pvPicture
    const credits = h('textarea', { rows: 3, value: o.intro.credits })
    credits.oninput = () => (o.intro.credits = credits.value)

    let running: AbortController | undefined
    const start = button(t('web_start_export'), () => {
        if (running) return running.abort()
        void (async () => {
            if (!(await canEncode(o))) return toast(t('web_video_unsupported'), true)
            app.pause()
            await app.pvReady()
            running = new AbortController()
            start.textContent = t('cancel')
            progress.hidden = false
            const began = performance.now()
            try {
                const blob = await exportVideo({ ...o, intro: intro(), background: background() }, app.editor.score, app.audio, (p) => {
                    progress.value = p
                    const left = p > 0.03 ? ((performance.now() - began) / p) * (1 - p) : 0
                    status.textContent = `${Math.round(p * 100)}%` + (left ? ` (${Math.ceil(left / 1000)} s)` : '')
                }, running.signal)
                download(blob, `${name || 'chart'}.mp4`)
            } catch (e) {
                if ((e as Error).name !== 'AbortError') toast(String((e as Error).message ?? e), true)
            }
            running = undefined
            progress.hidden = true
            status.textContent = ''
            start.textContent = t('web_start_export')
        })()
    }, 'primary')

    const again = () => app.openPanel('export')
    // Plays the slide in small, so that nobody has to export to see it
    const look = h('canvas', { width: 640, height: 360, className: 'intro-look' })
    if (o.intro.on) {
        const began = performance.now()
        const still = matchMedia('(prefers-reduced-motion: reduce)').matches
        let frame = 0
        const draw = () => {
            const time = still ? o.intro.seconds * 0.6 : ((performance.now() - began) / 1000) % (o.intro.seconds + 0.4)
            drawIntro(look.getContext('2d', { alpha: false })!, look.width, look.height, intro(), Math.min(o.intro.seconds, time), background())
            frame = requestAnimationFrame(draw)
        }
        draw()
        app.onPanelClose(() => cancelAnimationFrame(frame))
    }
    const chooseBackground = async () => {
        const f = await pickFile('image/*,video/*')
        if (!f) return
        const url = URL.createObjectURL(f)
        if (f.type.startsWith('video') || /\.(mp4|webm|mov|m4v)$/i.test(f.name)) {
            const v = document.createElement('video')
            v.muted = true
            v.playsInline = true
            v.preload = 'auto'
            v.src = url
            const ok = await new Promise<boolean>((r) => {
                v.onloadeddata = () => r(true)
                v.onerror = () => r(false)
            })
            if (!ok) return toast(t('error') + ': ' + f.name, true)
            o.background = v
        } else {
            const i = new Image()
            i.src = url
            await i.decode()
            o.background = i
        }
        backgroundName = f.name
        again()
    }
    const chooseCover = async () => {
        const f = await pickFile('image/*')
        if (!f) return
        o.intro.cover = await createImageBitmap(f)
        coverName = f.name
        again()
    }

    return [
        field(t('web_resolution'), select([[720, '1280 × 720'], [1080, '1920 × 1080']] as const, o.height, (v) => (o.height = v))),
        field(t('web_fps'), number(o.fps, (v) => (o.fps = Math.round(v)), { min: 1, max: 240, step: 1 })),
        field(t('web_codec'), select([['avc', 'H.264'], ['hevc', 'H.265']] as const, o.codec, (v) => (o.codec = v))),
        field(t('web_from') + ' (s)', number(o.from, (v) => (o.from = v), { min: 0, max: app.audio.duration })),
        field(t('web_to') + ' (s)', number(o.to, (v) => (o.to = Math.max(o.from + 0.5, v)), { min: 0.5 })),
        field(t('web_delay'), slider(o.delay, 0, 15, 0.5, (v) => (o.delay = v))),
        field(t('web_fadeout'), slider(o.fadeOut, 0, 10, 0.5, (v) => (o.fadeOut = v))),
        check(t('music_file'), o.music, (v) => (o.music = v)),
        check(t('notes_se'), o.sounds, (v) => (o.sounds = v)),
        check(t('waypoints'), o.waypoints, (v) => (o.waypoints = v)),
        h('h3', {}, t('background')),
        field(t('background'), h('div', { className: 'row', style: 'flex-wrap:nowrap' }, button(o.background ? backgroundName : t('web_bg_preview'), () => void chooseBackground(), 'grow'),
            o.background && iconButton('close', t('web_bg_preview'), () => ((o.background = undefined), again())))),
        ...(o.background instanceof HTMLVideoElement
            ? [field(t('web_bg_offset'), withSign(number(o.videoOffset, (v) => (o.videoOffset = v)))), check(t('web_bg_sync'), o.videoSync, (v) => (o.videoSync = v))]
            : []),
        h('h3', {}, t('web_intro')),
        check(t('web_intro'), o.intro.on, (v) => ((o.intro.on = v), again())),
        ...(o.intro.on ? [look] : []),
        field(t('web_intro_style'), select([['stars', 'Ensemble Stars'], ['basic', t('web_intro_basic')]] as const, o.intro.style, (v) => {
            o.intro.style = v
            if (v === 'stars' && (!o.intro.tier || !(TIERS as readonly string[]).includes(o.intro.tier))) o.intro.tier = 'Expert'
            again()
        })),
        field(t('title'), text(o.intro.title, (v) => (o.intro.title = v))),
        field(t('web_credits'), credits, true),
        field(t('jacket'), button(coverName || t('web_choose_file'), () => void chooseCover())),
        field(t('web_level'), h('div', { className: 'row', style: 'flex-wrap:nowrap' }, level, o.intro.style === 'stars'
            ? select(TIERS.map((v) => [v, v || t('none')] as const), o.intro.tier as (typeof TIERS)[number], (v) => (o.intro.tier = v))
            : text(o.intro.tier, (v) => (o.intro.tier = v), 'Expert'))),
        field(t('web_length') + ' (s)', slider(o.intro.seconds, 1, 10, 0.5, (v) => (o.intro.seconds = v))),
        colorField(t('accent_color'), o.intro.accent, (v) => (o.intro.accent = v), true),
        progress,
        status,
        start,
    ]
}
