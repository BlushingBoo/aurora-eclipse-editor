import { t } from '../i18n'
import { COLORS, liveTexts, roomOf } from '../live/session'
import { settings } from '../store/settings'
import type { App } from './app'
import { button, entry, h, icon, iconButton, toast } from './dom'
import { check, field, heading, percent, slider, text } from './panels'

/** The panel does not change while something in it has the focus, so a slider lets go of that along with the finger. */
const letsGo = (row: HTMLElement) => {
    row.querySelector('input')!.addEventListener('pointerup', (e) => (e.target as HTMLElement).blur())
    return row
}
/** Everything that has to do with others. It is only here, and always. */
const liveSettings = (app: App): Node[] => [
    heading(t('settings')),
    field(t('web_live_name'), text(settings.liveName, (v) => app.setLiveName(v), t('web_live_person'))),
    field(t('web_live_every'), letsGo(slider(settings.liveEvery / 1000, 0.2, 2, 0.1, (v) => (settings.liveEvery = Math.round(v * 1000)), (v) => v.toFixed(1) + ' s'))),
    h('p', { className: 'hint' }, t('web_live_every_hint')),
    check(t('web_chat_popups'), settings.chatPopups, (v) => (settings.chatPopups = v)),
    field(t('web_chat_opacity'), letsGo(slider(settings.chatOpacity, 0, 1, 0.05, (v) => app.setChatOpacity(v), percent))),
]

/** Kept while the panel is drawn anew, so a failed try can be repeated. */
let typed = ''
const joinRow = (app: App) => {
    const link = entry({ value: typed, placeholder: t('web_live_link'), aria: { label: t('web_live_link') }, inputMode: 'url', autocapitalize: 'off', oninput: () => void (typed = link.value) })
    const join = () => {
        const room = roomOf(link.value)
        if (!room) return toast(t('web_live_link_bad'), true)
        void app.openLive(room).then(() => app.live && (typed = ''))
    }
    link.addEventListener('keydown', (e) => {
        if (!e.isComposing && e.key === 'Enter') join()
    })
    const go = button(t('web_live_join'), join)
    go.disabled = app.liveState === 'joining'
    return h('div', { className: 'row' }, link, go)
}

/** "Chart together": invites others to the open chart, shows who is there and holds all settings for that. */
export const livePanel = (app: App): Node[] => {
    const { live, liveState } = app
    if (!live) {
        const wrong = liveTexts[liveState]
        const start = button(t(liveState === 'joining' ? 'web_live_joining' : 'web_live_start'), () => void app.startLive(), 'primary')
        start.disabled = liveState === 'joining'
        return [h('p', { className: 'hint' }, t('web_live_hint')), start, ...(wrong ? [h('p', { className: 'hint warn' }, t(wrong))] : []), heading(t('web_live_join_other')), joinRow(app), h('p', { className: 'hint' }, t('web_live_song_hint')), ...liveSettings(app)]
    }
    const link = app.liveLink!
    const address = h('p', { className: 'hint', style: 'user-select:all;overflow-wrap:anywhere', hidden: true }, link)
    const copy = button(t('web_live_copy'), () => {
        void Promise.resolve(navigator.clipboard?.writeText(link) ?? Promise.reject()).then(() => toast(t('web_live_copied')), () => (address.hidden = false))
    }, 'primary')
    const dot = (slot: number) => h('i', { className: 'who', style: `background:${COLORS[slot]}` })
    const crown = () => h('span', { className: 'crown', title: t('web_live_host'), role: 'img', aria: { label: t('web_live_host') } }, icon('crown'))
    const people = h('div', { className: 'list' },
        h('div', { className: 'person' }, dot(live.slot), h('span', { className: 'main' }, `${app.nameOf(live.slot, settings.liveName)} (${t('web_live_you')})`), live.host && crown()),
        ...live.people.map((p) => h('div', { className: 'person' }, dot(p.slot), h('span', { className: 'main' }, app.nameOf(p.slot, p.here.name)), p.host && crown(),
            iconButton('goto', t('web_live_goto'), () => app.goTo((app.live?.people.find((x) => x.me === p.me) ?? p).here.tick)),
            // The host may be here a second time, in another tab
            ...(live.host && !p.host ? [iconButton('crown', t('web_live_host_give'), () => void app.makeHost(p)), iconButton('kick', t('web_live_kick'), () => void app.kick(p), 'bad')] : []))))
    const song = app.songMissing
    const { progress } = live.post
    return [
        copy, address, people,
        ...(live.people.length ? [] : [h('p', { className: 'hint' }, t('web_live_alone'))]),
        ...(live.host ? [] : [h('p', { className: 'hint' }, t('web_live_host_hint'))]),
        ...(live.offline ? [h('p', { className: 'hint warn' }, t('web_live_offline'))] : []),
        ...(progress !== undefined ? [h('p', { className: 'hint' }, `${t('web_live_song_loading')} ${Math.round(progress * 100)}%`), h('progress', { max: 1, value: progress })] : []),
        ...(song && progress === undefined ? [h('p', { className: 'hint warn' }, `${t('web_live_song_missing')} ${song.name}`),
            h('div', { className: 'row' }, button(t('web_live_song_again'), () => app.retrySong()), button(t('web_open_music'), () => void app.openMusic()))] : []),
        button(t('web_live_leave'), () => void app.leaveLive()), h('p', { className: 'hint' }, t('web_live_leave_hint')),
        ...liveSettings(app),
    ]
}
