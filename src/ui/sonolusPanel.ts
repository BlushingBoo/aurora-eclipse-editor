import { t } from '../i18n'
import { checkChart, editorLink, LevelInfo, LevelLink, loadLevel, parseLink, Part, readInfo, SonolusError } from '../store/sonolus'
import type { App } from './app'
import { button, h, pickFile, toast } from './dom'
import { levelLink } from './levelLink'
import { field, text } from './panels'

const PARTS: Record<Part, string> = { info: 'web_sonolus_info', chart: 'web_sonolus_chart', song: 'web_sonolus_song', pictures: 'web_sonolus_pictures' }

export const sonolusPanel = (app: App): Node[] => {
    const status = h('p', { className: 'hint' }, t('web_sonolus_hint'))
    const byHand = h('div', { className: 'list', style: 'gap:10px', hidden: true })
    const input = text(levelLink.text, (v) => (levelLink.text = v), 'https://coconut.sonolus.com/aurora-eclipse/levels/…')
    input.inputMode = 'url'
    input.autocapitalize = 'off'
    input.spellcheck = false
    let running: AbortController | undefined
    const say = (s: string, bad = false) => {
        status.textContent = s
        status.classList.toggle('warn', bad)
    }
    const go = button(t('web_sonolus_load'), async () => {
        if (running) return running.abort()
        levelLink.text = input.value
        const level = parseLink(levelLink.text)
        if (!level) return say(t('web_sonolus_link'), true)
        if (!(await app.mayLeave())) return
        byHand.hidden = true
        const mine = (running = new AbortController())
        go.textContent = t('cancel')
        void loadLevel(level, mine.signal, (p) => say(t(PARTS[p]) + '…'))
            .then((loaded) => app.openLevel(loaded))
            .catch((e: unknown) => {
                if (mine.signal.aborted) return say(t('web_sonolus_hint'))
                const why = e instanceof SonolusError ? e.why : 'missing'
                say(t({ blocked: 'web_sonolus_blocked', info: 'web_sonolus_missing', missing: 'web_sonolus_missing', chart: 'web_sonolus_engine' }[why]), true)
                if (why === 'blocked') byHand.replaceChildren(...manual(app, level))
                byHand.hidden = why !== 'blocked'
            })
            .finally(() => {
                running = undefined
                go.textContent = t('web_sonolus_load')
            })
    }, 'primary')
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') go.click()
    })
    app.onPanelClose(() => running?.abort())
    const share = button(t('web_link_copy'), () => {
        const level = parseLink(input.value)
        if (!level) return say(t('web_sonolus_link'), true)
        const address = editorLink(level, location.origin + location.pathname)
        // Where the clipboard is out of reach, the link can still be copied from here
        void Promise.resolve(navigator.clipboard?.writeText(address) ?? Promise.reject()).then(() => toast(t('web_link_copied')), () => say(address))
    })
    if (levelLink.atOnce) {
        levelLink.atOnce = false
        go.click()
    }
    return [field(t('web_sonolus_url'), input, true), go, share, status, byHand]
}

/** Browsers may still open what they may not read, so the files can be fetched by hand. */
const manual = (app: App, level: LevelLink): Node[] => {
    const out = (href: string, label: string) => h('a', { className: 'btn', href, target: '_blank', rel: 'noopener noreferrer' }, label)
    const next = h('div', { className: 'list', style: 'gap:10px' })
    const area = h('textarea', { rows: 3, placeholder: '{"item":…' })
    area.oninput = () => {
        let info: LevelInfo
        try {
            info = readInfo(area.value, level)
        } catch {
            return next.replaceChildren(area.value.trim() ? h('p', { className: 'hint warn' }, t('web_sonolus_paste_bad')) : '')
        }
        let chart: File | undefined
        const pickChart = button(t('open'), () => void pickFile('').then(async (f) => {
            if (!f) return
            try {
                await checkChart(f)
            } catch {
                return toast(t('web_sonolus_engine'), true)
            }
            chart = f
            pickChart.textContent = '✓ ' + t('open')
        }))
        const pickSong = button(t('web_open_music'), async () => {
            if (!chart) return toast(t('web_sonolus_chart_first'), true)
            if (!(await app.mayLeave())) return
            void pickFile('').then((song) => song && app.openLevel({ info, chart: chart!, song }))
        }, 'primary')
        next.replaceChildren(
            h('p', { className: 'hint' }, '3. ' + t('web_sonolus_step3')),
            h('div', { className: 'row' }, out(info.data, t('web_sonolus_chart')), pickChart),
            h('div', { className: 'row' }, out(info.bgm, t('web_sonolus_song')), pickSong),
        )
    }
    return [h('p', { className: 'hint' }, '1. ' + t('web_sonolus_step1')), out(level.info, t('web_sonolus_info')), h('p', { className: 'hint' }, '2. ' + t('web_sonolus_step2')), area, next]
}
