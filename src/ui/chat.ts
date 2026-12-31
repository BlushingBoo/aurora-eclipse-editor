import { t } from '../i18n'
import type { ChatLine } from '../live/doc'
import { COLORS } from '../live/session'
import { settings } from '../store/settings'
import type { App } from './app'
import { h, iconButton, textField } from './dom'
import { allowSecondFinger } from './secondFinger'

/** How long a new message stays over the timeline while the chat is closed, in ms, and how many do at a time. */
const STAY = 8000
const AT_ONCE = 3
export const MAX_TEXT = 500

/** Messages between those who edit together, in the bottom left corner of the timeline and the preview. */
export class Chat {
    readonly el: HTMLElement
    private open = false
    private unread = 0
    /** Messages that came a moment ago, and until when they are shown. */
    private fresh = new Map<string, number>()
    private known = new Set<string>()
    private timer = 0
    /** Whoever scrolled up to read is left there. */
    private atEnd = true
    private badge = h('i', { className: 'badge', hidden: true })
    private list = h('div', { className: 'lines', role: 'log' })
    private toggle: HTMLButtonElement
    private field: HTMLInputElement
    private send: HTMLButtonElement

    constructor(private app: App) {
        this.toggle = iconButton('chat', t('web_chat'), () => this.show(!this.open), 'toggle')
        this.toggle.append(this.badge)
        this.field = textField({ enterKeyHint: 'send', placeholder: t('web_chat_write'), maxLength: MAX_TEXT, aria: { label: t('web_chat_write') } })
        this.field.addEventListener('keydown', (e) => {
            if (e.isComposing) return
            if (e.key === 'Enter') this.say()
            else if (e.key === 'Escape') this.show(false)
            else return
            e.preventDefault()
        })
        this.send = iconButton('send', t('web_chat_send'), () => this.say())
        // The field keeps the focus, or the keyboard of a phone would close after every message
        this.send.onpointerdown = (e) => e.preventDefault()
        this.el = h('div', { className: 'chat', hidden: true }, this.list, h('div', { className: 'write' }, this.toggle, this.field, this.send))
        allowSecondFinger(this.el)
        this.look()
        this.list.onscroll = () => (this.atEnd = this.list.scrollTop + this.list.clientHeight >= this.list.scrollHeight - 30)
        // The keyboard of a phone leaves less room, and the latest message still has to be seen
        new ResizeObserver(() => this.toEnd()).observe(this.list)
        this.draw()
    }

    /** Begins with the messages of a chart, of which some were seen before a reload. */
    start(lines: ChatLine[], seen?: ReadonlySet<string>) {
        this.known = new Set(lines.map((l) => l.id))
        this.fresh.clear()
        this.unread = seen ? lines.filter((l) => !l.mine && !seen.has(l.id)).length : 0
        this.update()
    }
    look() {
        this.el.style.setProperty('--solid', settings.chatOpacity * 100 + '%')
    }
    update() {
        const lines = this.app.live?.doc.lines ?? []
        this.el.hidden = !this.app.live
        if (!this.app.live) this.open = false
        for (const l of lines) {
            if (this.known.has(l.id)) continue
            this.known.add(l.id)
            if (l.mine || this.open) continue
            this.unread++
            if (settings.chatPopups) this.fresh.set(l.id, Date.now() + STAY)
        }
        this.draw()
    }
    private show(open: boolean) {
        this.open = open
        this.fresh.clear()
        this.unread = 0
        this.atEnd = true
        this.draw()
        if (!open) this.field.blur()
        // On a phone that would bring up the keyboard before anything could be read
        else if (!matchMedia('(pointer: coarse)').matches) this.field.focus()
    }
    private say() {
        const text = this.field.value.trim().slice(0, MAX_TEXT)
        if (!text) return
        this.field.value = ''
        this.atEnd = true
        this.app.say(text)
    }
    private toEnd() {
        if (this.atEnd) this.list.scrollTop = this.list.scrollHeight
    }
    private draw() {
        const { open, list, unread } = this
        clearTimeout(this.timer)
        const now = Date.now()
        for (const [id, until] of this.fresh) if (until <= now) this.fresh.delete(id)
        if (this.fresh.size) this.timer = window.setTimeout(() => this.draw(), Math.min(...this.fresh.values()) - now + 20)

        this.el.classList.toggle('open', open)
        this.field.hidden = this.send.hidden = !open
        this.toggle.classList.toggle('on', open)
        this.toggle.setAttribute('aria-expanded', String(open))
        this.toggle.setAttribute('aria-label', unread ? `${t('web_chat')} (${unread})` : t('web_chat'))
        this.badge.hidden = !unread
        this.badge.textContent = unread > 99 ? '99+' : String(unread)

        const all = this.app.live?.doc.lines ?? []
        const lines = open ? all : all.filter((l) => this.fresh.has(l.id)).slice(-AT_ONCE)
        list.hidden = !open && !lines.length
        list.replaceChildren(...lines.map((l) => h('p', { className: l.waiting ? 'waiting' : '' },
            h('b', { style: `color:${COLORS[l.slot]}` }, this.app.nameOf(l.slot, l.name)), ' ' + l.text,
            h('time', {}, new Date(l.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })))))
        if (open && !lines.length) list.append(h('p', { className: 'hint' }, t('web_chat_empty')))
        this.toEnd()
    }
}
