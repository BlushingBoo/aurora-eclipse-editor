import { t } from '../i18n'
import type { Sfx } from '../model/types'
import { settings, SfxDefaults } from '../store/settings'
import type { App } from './app'
import { button, h } from './dom'
import { field, select, sfxOptions, shared } from './panels'

const ROWS = [
    ['tap', 'tap', 'perfect'],
    ['flick', 'flick', 'flick'],
    ['hold', 'hold_start', 'perfect'],
    ['tick', 'web_tick', 'tick'],
    ['conn', 'web_connector', 'connect'],
] as const

/** MMW4A's defaults window: the sounds that new notes start with. */
export const openSfxDefaults = (app: App) => {
    const body = h('div', { className: 'sfx-defaults' })
    const set = (change: Partial<SfxDefaults>) => {
        settings.sfxDefaults = { ...settings.sfxDefaults, ...change }
        draw()
    }
    const draw = () => {
        const now = settings.sfxDefaults
        const all = shared([...ROWS], ([k]) => now[k])
        const mixed = [-1, t('web_mixed')] as [number, string]
        const every = select<number>([...sfxOptions(), ...(all === undefined ? [mixed] : [])], all ?? -1, (v) => {
            if (v < 0) return
            const sfx = v as Sfx
            set({ tap: sfx, flick: sfx, hold: sfx, tick: sfx, conn: sfx })
            void app.audio.tryOut('perfect', sfx)
        })
        const focus = [...body.querySelectorAll('select')].indexOf(document.activeElement as HTMLSelectElement)
        body.replaceChildren(
            field(t('web_all_sounds'), every),
            h('hr'),
            ...ROWS.map(([k, name, sound]) =>
                field(t(name), select(sfxOptions(), now[k], (v) => {
                    set({ [k]: v })
                    void app.audio.tryOut(sound, v)
                })),
            ),
        )
        body.querySelectorAll('select')[focus]?.focus()
    }
    draw()
    const close = () => {
        d.close()
        d.remove()
    }
    const d = h('dialog', { className: 'ask', aria: { label: t('web_sfx_defaults') }, oncancel: close },
        h('h2', {}, t('web_sfx_defaults')), h('p', { className: 'hint' }, t('web_sfx_defaults_hint')), body,
        h('div', { className: 'row end' }, button(t('web_close'), close, 'primary')))
    d.addEventListener('pointerdown', (e) => {
        const r = d.getBoundingClientRect()
        if (e.target === d && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) {
            e.preventDefault()
            close()
        }
    })
    document.body.append(d)
    d.showModal()
}
