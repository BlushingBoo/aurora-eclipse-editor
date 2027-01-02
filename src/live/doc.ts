import { Ids, SLOTS } from '../editor/draft'
import { OTHER_ID_BASE, Score } from '../model/types'
import { applyChange, Change, diff, Said, Song } from './change'

export interface Entry {
    id: string
    change: Change
}

export interface ChatLine extends Said {
    id: string
    mine?: boolean
    /** Not at the server yet. */
    waiting?: boolean
}
/** The chart as it was before someone began to change it, in case they have to be sent away. */
export interface Before {
    score: Score
    /** When that was, in ms. 0 if it was before this page came. */
    at: number
}
/** So many of the latest messages are kept. */
const LINES = 200
const MAX_BEFORE = 30
/** Others send what they like, so nothing about it is taken for granted. */
const line = (id: string, c: Said, mine: boolean): ChatLine => ({
    id, mine, name: String(c.name ?? '').slice(0, 40), slot: Number.isInteger(c.slot) && c.slot >= 0 && c.slot < SLOTS ? c.slot : 0,
    text: String(c.text ?? '').slice(0, 500), at: Number.isFinite(c.at) ? c.at : Date.now(),
})

/**
 * One person's view of a shared chart. `agreed` is what everybody has got, in the order
 * that the server gave the edits. One's own edits that are still on their way lie on top,
 * so nobody waits for the server.
 */
export class LiveDoc {
    readonly ids: Ids
    readonly waiting: Entry[] = []
    private seen = new Set<string>()
    private count = 0
    private chat: ChatLine[] = []
    /** By `me`. Nothing stands there for those who were at it before this page saw their first edit. */
    readonly before = new Map<string, Before | undefined>()
    /** Taking in edits from before this page came. */
    replaying = false

    constructor(public agreed: Score, public agreedSong: Song | undefined, slot: number, private me: string, private onLocal: () => void) {
        this.ids = { slot, note: 1, other: OTHER_ID_BASE }
    }

    /** Takes note of an edit that was just made here. */
    local(before: Score, after: Score) {
        const change = diff(before, after)
        if (change) this.send(change)
    }
    setSong(song: Song) {
        this.send({ song })
    }
    say(said: Said) {
        this.send({ chat: said })
    }
    /** All messages, one's own right away. */
    get lines(): ChatLine[] {
        return [...this.chat, ...this.waiting.flatMap((w) => (w.change.chat ? [{ ...line(w.id, w.change.chat, true), waiting: true }] : []))]
    }
    /** Messages from before a reload. The server forgets them after a while. */
    remember(lines: ChatLine[]) {
        const ids = new Set(lines.map((l) => l.id))
        this.chat = [...lines, ...this.chat.filter((l) => !ids.has(l.id))].slice(-LINES)
    }
    private send(change: Change) {
        this.waiting.push({ id: `${this.me}:${++this.count}`, change })
        this.onLocal()
    }
    /** Takes in what the server sent. Gives the chart to show, if it is another one than before. */
    receive(entries: Entry[]): Score | undefined {
        let others = false
        for (const e of entries) {
            // Sent again after a lost answer
            if (this.seen.has(e.id)) continue
            this.seen.add(e.id)
            const { chat } = e.change
            this.noteBefore(e)
            if (chat) {
                const at = this.waiting.findIndex((w) => w.id === e.id)
                if (at >= 0) this.waiting.splice(at, 1)
                this.chat = [...this.chat, line(e.id, chat, at >= 0)].slice(-LINES)
                continue
            }
            this.agreed = attempt(this.agreed, e.change)
            this.agreedSong = e.change.song ?? this.agreedSong
            const mine = this.waiting.findIndex((w) => w.id === e.id)
            if (mine >= 0) this.waiting.splice(mine, 1)
            else others = true
        }
        return others ? this.view() : undefined
    }
    private noteBefore({ id, change }: Entry) {
        const at = id.lastIndexOf(':')
        const who = id.slice(0, at)
        if (who === this.me || this.before.has(who)) return
        if (id.slice(at + 1) !== '1' && !this.talked.has(who)) this.before.set(who, undefined)
        // Words change nothing, so the first edit is still to come
        else if (change.chat) this.talked.add(who)
        else this.before.set(who, { score: this.agreed, at: this.replaying ? 0 : Date.now() })
        if (this.before.size > MAX_BEFORE) this.before.delete(this.before.keys().next().value!)
    }
    private talked = new Set<string>()
    view() {
        return this.waiting.reduce((s, w) => attempt(s, w.change), this.agreed)
    }
    get song() {
        return this.waiting.findLast((w) => w.change.song)?.change.song ?? this.agreedSong
    }
}
/** An edit that makes no sense is left out. As that goes for everyone, all still have the same chart. */
const attempt = (s: Score, c: Change) => {
    try {
        return applyChange(s, c)
    } catch (e) {
        console.warn('Skipped an edit', e)
        return s
    }
}
