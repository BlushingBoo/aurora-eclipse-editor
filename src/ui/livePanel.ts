import { t } from '../i18n'
import { COLORS, liveTexts } from '../live/session'
import { settings } from '../store/settings'
import type { App } from './app'
import { button, h, toast } from './dom'
import { field, text } from './panels'

/** The name that others see. It is in the settings too. */
export const liveName = (app: App) => field(t('web_live_name'), text(settings.liveName, (v) => app.setLiveName(v), t('web_live_person')))

/** "Edit together": invites others to the open chart and shows who is there. */
export const livePanel = (app: App): Node[] => {
    const { live, liveState } = app
    const name = liveName(app)
    if (!live) {
        const wrong = liveTexts[liveState]
        const start = button(t(liveState === 'joining' ? 'web_live_joining' : 'web_live_start'), () => void app.startLive(), 'primary')
        start.disabled = liveState === 'joining'
        return [h('p', { className: 'hint' }, t('web_live_hint')), name, start, ...(wrong ? [h('p', { className: 'hint warn' }, t(wrong))] : []), h('p', { className: 'hint' }, t('web_live_song_hint'))]
    }
    const link = app.liveLink!
    const address = h('p', { className: 'hint', style: 'user-select:all;overflow-wrap:anywhere', hidden: true }, link)
    const copy = button(t('web_live_copy'), () => {
        void Promise.resolve(navigator.clipboard?.writeText(link) ?? Promise.reject()).then(() => toast(t('web_live_copied')), () => (address.hidden = false))
    }, 'primary')
    const dot = (slot: number) => h('i', { className: 'who', style: `background:${COLORS[slot]}` })
    const people = h('div', { className: 'list' },
        h('div', { className: 'person' }, dot(live.slot), h('span', { className: 'main' }, `${app.nameOf(live.slot, settings.liveName)} (${t('web_live_you')})`)),
        ...live.people.map((p) => h('div', { className: 'person' }, dot(p.slot), h('span', { className: 'main' }, app.nameOf(p.slot, p.here.name)), button(t('web_live_goto'), () => app.goTo(p.here.tick)))))
    const song = app.songMissing
    const { progress } = live.post
    return [
        copy, address, people,
        ...(live.people.length ? [] : [h('p', { className: 'hint' }, t('web_live_alone'))]),
        ...(live.offline ? [h('p', { className: 'hint warn' }, t('web_live_offline'))] : []),
        ...(progress !== undefined ? [h('p', { className: 'hint' }, `${t('web_live_song_loading')} ${Math.round(progress * 100)}%`), h('progress', { max: 1, value: progress })] : []),
        ...(song && progress === undefined ? [h('p', { className: 'hint warn' }, `${t('web_live_song_missing')} ${song.name}`),
            h('div', { className: 'row' }, button(t('web_live_song_again'), () => app.retrySong()), button(t('web_open_music'), () => void app.openMusic()))] : []),
        name, button(t('web_live_leave'), () => void app.leaveLive()), h('p', { className: 'hint' }, t('web_live_leave_hint')),
    ]
}
