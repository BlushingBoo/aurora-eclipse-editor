/** Editing a chart together: talks to api/live.js and keeps a LiveDoc up to date. */
import { gunzip, gzip } from '../model/entities'
import { Score } from '../model/types'
import { pack, Packed, Song, unpack } from './change'
import { Before, Entry, LiveDoc } from './doc'
import { SongMail, SongPost } from './songPost'

/** What the others see of someone. */
export interface Here {
    name: string
    /** Position of the playback cursor. */
    tick: number
    /** Selected objects. */
    sel: number[]
    /** The layer's key. */
    layer: string
    /** Id of the song that is loaded. */
    song?: string
}
export interface Person {
    me: string
    /** Stays the same when they load the page again. */
    id: string
    slot: number
    /** The only one who changes the song and sends others away. */
    host: boolean
    here: Here
}
export const COLORS = ['#ff8a5c', '#5ce1c6', '#c79bff', '#8ce05a', '#ff7ac0', '#6bc1ff', '#ffb52e', '#d8d8e6']

export class LiveError extends Error {
    constructor(
        /** `gone`: no such room. `full`: all places are taken. `left`: away for too long. `kicked`: sent away by the host. `database`: the host has none. `offline`: no answer. */
        readonly why: 'gone' | 'full' | 'left' | 'kicked' | 'database' | 'offline' | 'other',
    ) {
        super(why)
    }
}
const call = async <T>(body: Record<string, unknown>): Promise<T> => {
    let r: Response
    try {
        r = await fetch('./api/live', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(20_000) })
    } catch {
        throw new LiveError('offline')
    }
    // Asked too often for the host's taste
    if (r.status === 429) throw new LiveError('offline')
    // Without the mark this is the host's own page, for a function that it does not run
    if (!r.headers.has('x-aurora-live')) throw new LiveError(r.status >= 500 ? 'offline' : 'database')
    const out = await r.json().catch(() => ({ why: 'offline' }))
    if (r.ok) return out as T
    throw new LiveError(['gone', 'full', 'left', 'kicked', 'database'].includes(out.why) ? out.why : r.status >= 500 ? 'offline' : 'other')
}

const newId = (length = 22) => Array.from(crypto.getRandomValues(new Uint8Array(length)), (b) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[b & 63]).join('')
/**
 * What the server knows someone by, different in every room. Nobody else learns it, so nobody
 * can pass as the host. It is kept, so the host is still that after loading the page again.
 */
const KEYS = 'aurora-live-keys'
const keyFor = (room: string) => {
    let known: [string, string][] = []
    try {
        known = JSON.parse(localStorage.getItem(KEYS) ?? '[]')
    } catch {}
    const key = known.find(([r]) => r === room)?.[1] ?? newId()
    try {
        localStorage.setItem(KEYS, JSON.stringify([[room, key], ...known.filter(([r]) => r !== room)].slice(0, 20)))
    } catch {}
    return key
}
const encode = async (p: Packed) => {
    const bytes = new Uint8Array(await (await gzip(JSON.stringify(p))).arrayBuffer())
    let s = ''
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return btoa(s)
}
const decode = async (s: string) => JSON.parse(await gunzip(new Blob([Uint8Array.from(atob(s), (c) => c.charCodeAt(0))]))) as Packed

/** The room that an invite link leads to, wherever the editor is hosted. Its bare id will do too. */
export const roomOf = (link: string) => /(?:[?&]live=|^)([\w-]{22})(?![\w-])/.exec(link.trim())?.[1]

export type LiveState = 'off' | 'joining' | 'on' | LiveError['why']
export const liveTexts: Partial<Record<LiveState, string>> = { gone: 'web_live_gone', full: 'web_live_full', kicked: 'web_live_kicked', database: 'web_live_database', offline: 'web_live_failed', other: 'web_live_failed' }

export interface LiveHooks {
    here: () => Here
    /** The wish for how often to ask, in ms. */
    every: () => number
    /** True in the middle of a gesture, when the chart must not change underneath. */
    busy: () => boolean
    /** `chart`: the host has opened another one. */
    adopt: (score: Score, chart?: { name: string }) => void
    /** Someone came, went or moved, or the connection changed. */
    changed: () => void
    /** Messages came, or one's own reached the server. */
    chat: () => void
    /** The chart as it is here right now. */
    score: () => Score
    /** The chart has got a song, maybe one that is missing here, or has none any more. `before` is the chart without the news that came with it, if it still is the same chart. */
    song: (song?: Song, before?: Score) => void
    songFile: (id: string) => Promise<Blob | undefined>
    gotSong: (song: Song, file: Blob) => void
    ended: (why: LiveError['why']) => void
}
interface SyncAnswer {
    entries: (Entry & { seq: number })[]
    last: number
    long: boolean
    people: Person[]
    host: boolean
    mail: { from: string; body: string }[]
}

/** Between two questions to the server: when someone else is there and something happens (unless set otherwise), when nothing does, and when alone for a while. */
const [QUICK, CALM, ALONE] = [1000, 3000, 6000]
/** The host publishes no limits or prices for requests, so nobody gets to ask more often than this. */
const FASTEST = 200
const FIRST_SEND = 200
/** After a failure it does not ask faster than usual for so long. */
const CAREFUL = 60_000

/** Someone who was away for so long has come anew, and not just loaded the page again. */
const NEW_VISIT = 600_000
/** Finds the chart from before someone came, over all the times that they loaded the page. */
export class Visits {
    private known = new Map<string, { mes: Set<string>; seen: number }>()
    constructor(private before: () => Map<string, Before | undefined>) {}

    see(id: string, me: string, now = Date.now()) {
        const v = this.known.get(id)
        if (!v || now - v.seen > NEW_VISIT) return void this.known.set(id, { mes: new Set([me]), seen: now })
        v.mes.add(me)
        v.seen = now
    }
    /** `none`: no edits yet. Nothing: they had begun before this page came. */
    of(id: string): Before | 'none' | undefined {
        const all = [...(this.known.get(id)?.mes ?? [])].filter((me) => this.before().has(me)).map((me) => this.before().get(me))
        if (!all.length) return 'none'
        if (all.includes(undefined)) return
        return all.reduce((a, b) => (b!.at < a!.at ? b : a))
    }
    /** Those who were here already, and whose first edit is not among the ones that the server still has. */
    early(people: { id: string; me: string }[]) {
        for (const { id, me } of people) if (!this.known.get(id)?.mes.has(me) && !this.before().has(me)) this.before().set(me, undefined)
    }
    /** To find it all again after loading the page. */
    save(): Kept {
        return { visits: [...this.known].map(([id, v]) => [id, [...v.mes]]), before: [...this.before()] }
    }
    load({ visits, before }: Kept, now = Date.now()) {
        for (const [id, mes] of visits) this.known.set(id, { mes: new Set(mes), seen: now })
        for (const [me, b] of before) this.before().set(me, b)
    }
    /** Changes whenever there is something new to save. */
    get stamp() {
        return [...[...this.known.values()].flatMap((v) => [...v.mes]), '', ...this.before().keys()].join()
    }
}
export interface Kept {
    visits: [id: string, mes: string[]][]
    before: [me: string, before: Before | undefined][]
}

export class LiveSession {
    people: Person[] = []
    /** Whether that is oneself. */
    host = false
    /** The last answer failed, so edits are piling up here. */
    offline = false
    readonly post: SongPost
    private seq: number
    private heldBack: Entry[] = []
    private timer = 0
    private running = false
    private closed = false
    private fails = 0
    private failedAt = -Infinity
    private lastAction = Date.now()
    private lastHere = ''
    private lastSong = ''
    private mail: { to: string; body: string }[] = []
    private saving = false

    private constructor(readonly room: string, private me: string, private key: string, readonly slot: number, seq: number, readonly doc: LiveDoc, private hooks: LiveHooks) {
        this.seq = seq
        this.post = new SongPost({
            send: (to, m) => {
                this.mail.push({ to, body: JSON.stringify(m) })
                this.wake(0)
            },
            file: hooks.songFile,
            changed: hooks.changed,
        })
        document.addEventListener('visibilitychange', this.onVisible)
        addEventListener('pagehide', this.onHide)
        addEventListener('online', this.onVisible)
    }

    static async start(score: Score, song: Song | undefined, name: string, hooks: LiveHooks) {
        const [room, me] = [newId(), newId(16)]
        const key = keyFor(room)
        const { slot } = await call<{ slot: number }>({ op: 'create', room, me, key, name, doc: await encode(pack(score, song)) })
        const session = LiveSession.make(room, me, key, slot, 0, score, song, [], hooks)
        session.host = true
        return session
    }
    /**
     * `unsent` are edits from before a reload that may not have reached the server. `chart` tells which one they belong to.
     * Gives `other` if the host has opened another chart since.
     */
    static async join(room: string, unsent: Entry[], hooks: LiveHooks, kept?: Kept, chart?: string) {
        const [me, key] = [newId(16), keyFor(room)]
        const r = await call<{ slot: number; name: string; doc: string; seq: number }>({ op: 'join', room, me, key })
        const packed = await decode(r.doc)
        const session = LiveSession.make(room, me, key, r.slot, r.seq, unpack(packed), packed.song, unsent, hooks)
        // The saved chart may be older than the last edits
        if (kept) session.visits.load(kept)
        session.doc.replaying = true
        let last = Infinity
        while (session.seq < last) last = (await session.exchange()).last
        session.doc.replaying = false
        const now = session.doc.chart
        const other = !!now && now !== chart
        if (other) session.doc.dropWaiting()
        return { session, name: r.name, score: session.doc.view(), other }
    }
    private static make(room: string, me: string, key: string, slot: number, seq: number, score: Score, song: Song | undefined, unsent: Entry[], hooks: LiveHooks) {
        const doc = new LiveDoc(score, song, slot, me, () => session.acted(session.sendAfter))
        doc.waiting.push(...unsent)
        const session: LiveSession = new LiveSession(room, me, key, slot, seq, doc, hooks)
        return session
    }
    /** Begins to ask by itself. */
    run() {
        this.running = true
        this.noteSong()
        this.wake(0)
    }

    /** Lets the others know right away that something about oneself is different. */
    tell() {
        this.acted(0)
    }
    private acted(soon: number) {
        this.lastAction = Date.now()
        this.wake(soon)
    }
    private due = 0
    /** Asks in so many milliseconds, unless that was going to happen earlier anyway. */
    private wake(ms: number) {
        if (!this.running || this.closed) return
        const due = Date.now() + ms
        if (this.timer && this.due <= due) return
        clearTimeout(this.timer)
        this.due = due
        this.timer = window.setTimeout(() => void this.turn(), ms)
    }
    private asking = false
    private async turn() {
        this.timer = 0
        if (this.asking || this.closed) return
        this.asking = true
        try {
            await this.exchange()
            this.fails = 0
            if (this.offline) {
                this.offline = false
                this.hooks.changed()
            }
        } catch (e) {
            let why = e instanceof LiveError ? e.why : 'other'
            // It was there a moment ago, so the host is most likely just being updated
            if (why === 'database') why = 'offline'
            if (why !== 'offline' && why !== 'other') {
                this.asking = false
                this.close()
                return this.hooks.ended(why)
            }
            if (why === 'other') console.warn('Chart together', e)
            this.fails++
            this.failedAt = Date.now()
            if (this.fails > 1 && !this.offline) {
                this.offline = true
                this.hooks.changed()
            }
        }
        this.asking = false
        this.wake(this.pause())
    }
    private get quick() {
        const every = Math.max(FASTEST, this.hooks.every())
        return Date.now() - this.failedAt < CAREFUL ? Math.max(QUICK, every) : every
    }
    private get sendAfter() {
        return Math.min(FIRST_SEND, this.quick)
    }
    private pause() {
        const { quick } = this
        if (this.fails) return Math.min(15_000, 1000 * 2 ** (this.fails - 1))
        if (this.mail.length) return 0
        if (this.doc.waiting.length) return this.sendAfter
        if (this.post.active) return Math.min(QUICK, quick)
        if (document.hidden) return 10_000
        const still = Date.now() - this.lastAction
        // Someone who has just gone may only be loading the page again
        if (!this.people.length) return still < 120_000 ? CALM : ALONE
        return still < 30_000 ? quick : Math.max(CALM, quick)
    }
    private async exchange(): Promise<SyncAnswer> {
        const here = this.hooks.here()
        const mail = this.mail.slice(0, 8)
        // Not too much at a time, since a server refuses what is too big
        const entries: Entry[] = []
        let size = 0
        // What is left from before a reload waits until it is clear that it still fits
        for (const w of this.doc.replaying ? [] : this.doc.waiting.slice(0, 100)) {
            size += JSON.stringify(w).length
            if (entries.length && size > 1_500_000) break
            entries.push(w)
        }
        const r = await call<SyncAnswer>({ op: 'sync', ...this.self, since: this.seq, here, entries, mail })
        this.mail.splice(0, mail.length)
        for (const e of r.entries) this.seq = Math.max(this.seq, e.seq)
        this.heldBack.push(...r.entries)
        const people = JSON.stringify([r.people, here])
        if (people !== this.lastHere || r.entries.length) this.lastAction = Date.now()
        this.lastHere = people
        const who = (list: Person[]) => list.map((p) => p.me).join()
        const moved = this.host !== r.host || JSON.stringify(this.people) !== JSON.stringify(r.people)
        this.host = r.host
        if (who(this.people) !== who(r.people)) this.post.present(r.people.map((p) => p.me))
        this.people = r.people
        this.flush()
        if (this.doc.replaying && this.seq >= r.last) this.visits.early(r.people)
        for (const p of r.people) this.visits.see(p.id, p.me)
        if (moved) this.hooks.changed()
        for (const m of r.mail) void this.post.receive(m.from, JSON.parse(m.body) as SongMail)
        // One of those present saves for everyone
        if (r.long && this.seq === r.last && !this.heldBack.length && this.people.every((p) => p.slot > this.slot)) void this.save()
        return r
    }
    /** Shows what has come, unless a finger is holding on to the chart right now. */
    flush() {
        if (!this.heldBack.length || (this.running && this.hooks.busy())) return
        const news = this.heldBack.splice(0)
        const before = this.hooks.score()
        const next = this.doc.receive(news)
        if (!this.running) return
        if (news.some((e) => e.change.chat)) this.hooks.chat()
        const chart = next && this.doc.takeNewChart()
        if (next) this.hooks.adopt(next, chart)
        this.noteSong(chart ? undefined : before)
    }
    private noteSong(before?: Score) {
        const { song } = this.doc
        if ((song?.id ?? '') === this.lastSong) return
        this.lastSong = song?.id ?? ''
        this.hooks.song(song, before)
    }
    /** Asks someone who has it for the song. */
    async fetchSong(song: Song, from: string) {
        const file = await this.post.ask(from, song.id)
        if (file && !this.closed) this.hooks.gotSong(song, file)
        return !!file
    }
    private get self() {
        return { room: this.room, me: this.me, key: this.key }
    }
    /** What the chart was like before someone's first edit of this visit, if this browser saw that. */
    readonly visits: Visits = new Visits(() => this.doc.before)
    /** Hands over the role of the host. False if they are gone. */
    async makeHost(whom: string) {
        const r = await call<{ missing?: boolean }>({ op: 'host', ...this.self, whom })
        this.tell()
        return !r.missing
    }
    /** Sends someone away for as long as the room exists. `address` tells whether that also goes for others at their internet address, `app` that it at least goes for all programs without a key there. */
    kick(whom: string) {
        return call<{ missing?: boolean; address?: boolean; app?: boolean }>({ op: 'kick', ...this.self, whom })
    }
    /** Waits until everything that the server has is in the chart here. */
    async catchUp() {
        for (let i = 0; i < 100 && (this.asking || this.hooks.busy()); i++) await new Promise((r) => setTimeout(r, 100))
        if (this.closed) throw new LiveError('left')
        this.asking = true
        try {
            let last = Infinity
            while (this.seq < last) last = (await this.exchange()).last
            this.flush()
        } finally {
            this.asking = false
            this.wake(this.pause())
        }
    }
    private async save() {
        if (this.saving) return
        this.saving = true
        const { seq } = this
        await call({ op: 'save', ...this.self, seq, doc: await encode(pack(this.doc.agreed, this.doc.agreedSong)) }).catch(() => undefined)
        this.saving = false
    }

    private onVisible = () => {
        if (document.hidden) return this.wake(0)
        this.fails = 0
        this.acted(0)
    }
    /** The page may be gone in a moment, so the last edits leave with it. */
    private onHide = () => {
        const entries = this.doc.waiting.slice(0, 100)
        const body = JSON.stringify({ op: 'leave', ...this.self, entries })
        // Edits too big for that are kept with the chart and sent when it is opened again
        navigator.sendBeacon('./api/live', body.length < 60_000 ? body : JSON.stringify({ op: 'leave', ...this.self }))
    }
    close() {
        if (this.closed) return
        this.closed = true
        clearTimeout(this.timer)
        this.post.close()
        document.removeEventListener('visibilitychange', this.onVisible)
        removeEventListener('pagehide', this.onHide)
        removeEventListener('online', this.onVisible)
    }
    /** For good, so a host hands over the role. */
    async leave() {
        // What was done in the last moment still belongs to the others
        this.flush()
        const last = this.doc.waiting.length && !this.closed ? this.exchange().catch(() => undefined) : undefined
        this.close()
        await last
        await call({ op: 'leave', ...this.self, bye: true }).catch(() => undefined)
    }
}
