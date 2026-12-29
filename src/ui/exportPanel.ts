import { t } from '../i18n'
import { canEncode, exportVideo, VideoOptions } from '../preview/video'
import { download } from '../store/library'
import type { App } from './app'
import { button, h, pickFile, toast } from './dom'
import { check, field, number, select, slider, text } from './panels'

let options: VideoOptions | undefined
let backgroundName = ''
let coverName = ''

export const exportPanel = (app: App): Node[] => {
    const name = app.editor.fileName.replace(/\.gz$/, '')
    const o = (options ??= {
        height: 720, fps: 60, codec: 'avc', music: true, sounds: true, delay: 0, from: 0, to: 0, fadeOut: 1, waypoints: false,
        videoOffset: 0, videoSync: true,
        intro: { on: false, title: name, credits: '', tier: '', level: '', seconds: 4, accent: '#4a94ff' },
    })
    if (!o.to || o.to > app.audio.duration) o.to = +app.audio.duration.toFixed(2)
    const progress = h('progress', { max: 1, value: 0, hidden: true })
    const status = h('p', { className: 'hint' })
    const accent = h('input', { type: 'color', value: o.intro.accent })
    accent.oninput = () => (o.intro.accent = accent.value)
    const credits = h('textarea', { rows: 3, value: o.intro.credits })
    credits.oninput = () => (o.intro.credits = credits.value)

    let running: AbortController | undefined
    const start = button(t('web_start_export'), () => {
        if (running) return running.abort()
        void (async () => {
            if (!(await canEncode(o))) return toast(t('web_video_unsupported'), true)
            app.pause()
            running = new AbortController()
            start.textContent = t('cancel')
            progress.hidden = false
            const began = performance.now()
            try {
                const blob = await exportVideo(o, app.editor.score, app.audio, (p) => {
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
        field(t('background'), button(backgroundName || t('web_choose_file'), () => void chooseBackground())),
        ...(o.background instanceof HTMLVideoElement
            ? [field(t('web_bg_offset'), number(o.videoOffset, (v) => (o.videoOffset = v))), check(t('web_bg_sync'), o.videoSync, (v) => (o.videoSync = v))]
            : []),
        h('h3', {}, t('web_intro')),
        check(t('web_intro'), o.intro.on, (v) => (o.intro.on = v)),
        field(t('title'), text(o.intro.title, (v) => (o.intro.title = v))),
        field(t('web_credits'), credits, true),
        field(t('jacket'), button(coverName || t('web_choose_file'), () => void chooseCover())),
        field(t('web_level'), h('div', { className: 'row', style: 'flex-wrap:nowrap' }, text(o.intro.level, (v) => (o.intro.level = v), '28+'), text(o.intro.tier, (v) => (o.intro.tier = v), 'Expert'))),
        field(t('web_length') + ' (s)', slider(o.intro.seconds, 1, 10, 0.5, (v) => (o.intro.seconds = v))),
        field(t('accent_color'), accent),
        progress,
        status,
        start,
    ]
}
