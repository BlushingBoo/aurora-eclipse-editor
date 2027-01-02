import { PGlite } from '@electric-sql/pglite'
import { beforeAll, describe, expect, it } from 'vitest'
// @ts-expect-error plain JavaScript
import { addressOf, POST, SLOTS, useDatabase } from '../api/live.js'
import { SLOTS as EDITOR_SLOTS } from '../src/editor/draft'

const db = new PGlite()
const call = async (body: unknown, headers: Record<string, string> = {}) => {
    const r: Response = await POST(new Request('https://editor.example/api/live', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers }))
    return { status: r.status, ...(await r.json()) }
}
const id = (s: string) => s.padEnd(12, '0')
const entry = (n: string, life = 1) => ({ id: n, change: { life } })

describe('rooms on the server', () => {
    beforeAll(() => void useDatabase((sql: string, params: unknown[]) => db.query(sql, params)))
    const room = id('room')
    const [a, b] = [id('anna'), id('ben')]
    const sync = (me: string, since: number, more = {}) => call({ op: 'sync', room, me, since, ...more })

    it('open, let others in and pass on edits in one order', async () => {
        expect(await call({ op: 'join', room, me: b })).toMatchObject({ status: 404, why: 'gone' })
        expect(await call({ op: 'create', room, me: a, name: 'Song', doc: 'DOC' })).toMatchObject({ status: 200, slot: 0 })
        expect(await call({ op: 'join', room, me: b })).toMatchObject({ slot: 1, name: 'Song', doc: 'DOC', seq: 0 })
        await sync(a, 0, { entries: [entry('a:1'), entry('a:2')] })
        const r = await sync(b, 0, { entries: [entry('b:1')], here: { tick: 5 } })
        expect(r.entries.map((e: { id: string; seq: number }) => [e.seq, e.id])).toEqual([[1, 'a:1'], [2, 'a:2'], [3, 'b:1']])
        expect((await sync(a, 2)).people).toMatchObject([{ me: b, slot: 1, host: false, here: { tick: 5 } }])
    })
    it('keep an edit once, even if it is sent again', async () => {
        await sync(a, 3, { entries: [entry('a:2'), entry('a:3')] })
        const both = await Promise.all([sync(a, 3, { entries: [entry('a:4')] }), sync(a, 3, { entries: [entry('a:4')] })])
        expect(both.map((r) => r.status)).toEqual([200, 200])
        const r = await sync(b, 3)
        expect(r.entries.map((e: { id: string; seq: number }) => [e.seq, e.id])).toEqual([[4, 'a:3'], [5, 'a:4']])
        expect(r.last).toBe(5)
    })
    it('deliver mail to one person, once', async () => {
        await sync(a, 5, { mail: [{ to: b, body: 'hi' }, { to: b, body: 'there' }] })
        expect((await sync(a, 5)).mail).toEqual([])
        expect((await sync(b, 5)).mail).toEqual([{ from: a, body: 'hi' }, { from: a, body: 'there' }])
        expect((await sync(b, 5)).mail).toEqual([])
    })
    it('save the chart now and then and forget old edits', async () => {
        for (let i = 0; i < 5; i++) await sync(a, 5, { entries: Array.from({ length: 100 }, (_, k) => entry(`x:${i}:${k}`)) })
        expect((await sync(a, 400)).long).toBe(true)
        expect((await sync(a, 5)).entries.length).toBe(300)
        await call({ op: 'save', room, me: a, seq: 9999, doc: 'NO' })
        await call({ op: 'save', room, me: a, seq: 500, doc: 'NEW' })
        await call({ op: 'save', room, me: b, seq: 450, doc: 'OLD' })
        expect(await call({ op: 'join', room, me: id('cleo') })).toMatchObject({ slot: 2, doc: 'NEW', seq: 500 })
        expect((await sync(a, 500)).entries.map((e: { seq: number }) => e.seq)).toEqual([501, 502, 503, 504, 505])
        expect(await sync(a, 100)).toMatchObject({ status: 410 })
    })
    it('have a number of places', async () => {
        expect(SLOTS).toBe(EDITOR_SLOTS)
        const all = await Promise.all(Array.from({ length: 6 }, (_, i) => call({ op: 'join', room, me: id('p' + i) })))
        expect(all.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 200, 409])
        expect(new Set(all.map((r) => r.slot).filter((s) => s !== undefined)).size).toBe(5)
        await call({ op: 'leave', room, me: b, entries: [entry('b:last')] })
        expect((await sync(a, 505)).entries.map((e: { id: string }) => e.id)).toEqual(['b:last'])
        await call({ op: 'leave', room, me: b, entries: [entry('b:late')] })
        expect((await sync(a, 506)).entries).toEqual([])
        expect(await call({ op: 'join', room, me: id('dora') })).toMatchObject({ slot: 1 })
        expect(await sync(b, 506)).toMatchObject({ status: 410, why: 'left' })
    })
    it('refuse what is not theirs', async () => {
        for (const x of ['', 'x', '{}', '[]', 'null', { op: 'toString' }, { op: 'sync', room, me: a, since: 'x' }, { op: 'sync', room, me: a, since: 1, entries: [{ id: 1 }] }, { op: 'join', room: "x'; drop table live_rooms", me: a }])
            expect((await call(x)).status).toBe(400)
        expect((await call({ op: 'join', room, me: a }, { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    })
})

describe('the host', () => {
    const room = id('hosted')
    const person = (name: string, ip: string, ...keys: (string | undefined)[]) => {
        const key = keys.length ? keys[0] : id('key-' + name.replace(/\./g, '_'))
        const me = id(name.replace(/\./g, '_'))
        const headers: Record<string, string> = ip ? { 'x-forwarded-for': ip + ', 10.0.0.1' } : {}
        return {
            me, ip,
            call: (op: string, more = {}) => call({ op, room, me, key, ...more }, headers),
            sync: (more = {}) => call({ op: 'sync', room, me, key, since: 0, ...more }, headers),
        }
    }
    const [anna, ben, cleo] = [person('anna', '1.1.1.1'), person('ben', '2.2.2.2'), person('cleo', '3.3.3.3')]
    const age = (me: string, by: string) => db.query(`update live_people set at = now() - $2::interval where me = $1`, [me, by])

    it('works on tables from before there was one', async () => {
        const old = new PGlite()
        await old.exec(`create table live_rooms (id text primary key, name text not null, base text not null, base_seq bigint not null default 0, seq bigint not null default 0, used timestamptz not null default now());
            create table live_entries (room text not null references live_rooms on delete cascade, seq bigint not null, id text not null, body text not null, primary key (room, seq));
            create table live_people (room text not null references live_rooms on delete cascade, me text not null, slot int not null, here text not null default '{}', at timestamptz not null default now(), primary key (room, me), unique (room, slot));
            create table live_mail (n bigserial primary key, room text not null references live_rooms on delete cascade, whom text not null, sender text not null, body text not null);
            insert into live_rooms (id, name, base) values ('${room}', 'Old', 'DOC'); insert into live_people (room, me, slot) values ('${room}', '${ben.me}', 0)`)
        useDatabase((sql: string, params: unknown[]) => old.query(sql, params))
        // Someone who opened the page before the update goes on, and becomes the host for want of one
        const both = await Promise.all([call({ op: 'sync', room, me: ben.me, since: 0 }), anna.call('join')])
        expect(both).toMatchObject([{ status: 200 }, { status: 200, slot: 1 }])
        expect((await call({ op: 'sync', room, me: ben.me, since: 0 })).host).toBe(true)
        expect((await anna.sync()).people).toMatchObject([{ me: ben.me, host: true }])
        useDatabase((sql: string, params: unknown[]) => db.query(sql, params))
    })
    it('is whoever shared the chart, and alone can change the song', async () => {
        await anna.call('create', { name: 'Song', doc: 'DOC' })
        await ben.call('join')
        await cleo.call('join')
        expect(await anna.sync()).toMatchObject({ host: true, people: [{ me: ben.me, host: false }, { me: cleo.me, host: false }] })
        const song = (s: string) => ({ id: s, name: s })
        await ben.sync({ entries: [{ id: 'b:1', change: { song: song('x'), life: 5 } }] })
        await anna.sync({ entries: [{ id: 'a:1', change: { song: song('y') } }] })
        const r = await cleo.sync()
        expect(r).toMatchObject({ host: false, people: [{ me: anna.me, host: true }, { me: ben.me, host: false }] })
        expect(r.entries.map((e: { change: unknown }) => e.change)).toEqual([{ life: 5 }, { song: song('y') }])
        expect(JSON.stringify(r)).not.toContain('key-')
    })
    it('alone can open another chart, which those who come later get the name of', async () => {
        await ben.sync({ entries: [{ id: 'b:2', change: { life: 6, chart: { name: 'Mine' } } }] })
        await anna.sync({ entries: [{ id: 'a:2', change: { life: 7, chart: { name: 'Next' } } }] })
        expect((await cleo.sync()).entries.slice(-2).map((e: { change: unknown }) => e.change)).toEqual([{ life: 6 }, { life: 7, chart: { name: 'Next' } }])
        expect((await person('eve', '5.5.5.5').call('join')).name).toBe('Next')
        await call({ op: 'leave', room, me: id('eve'), key: id('key-eve') })
    })
    it('cannot be played by someone who only knows the name', async () => {
        for (const op of ['host', 'kick']) {
            expect(await ben.call(op, { whom: cleo.me })).toMatchObject({ status: 403 })
            expect(await call({ op, room, me: anna.me, whom: cleo.me })).toMatchObject({ status: 403 })
            expect(await call({ op, room, me: anna.me, key: id('guess'), whom: cleo.me })).toMatchObject({ status: 403 })
        }
        expect(await call({ op: 'sync', room, me: anna.me, since: 0 })).toMatchObject({ status: 410 })
        await call({ op: 'leave', room, me: anna.me })
        expect((await anna.sync()).status).toBe(200)
    })
    it('hands the role over', async () => {
        await anna.call('host', { whom: ben.me })
        expect((await anna.sync()).host).toBe(false)
        expect((await ben.sync()).host).toBe(true)
        expect(await ben.call('host', { whom: id('nobody') })).toMatchObject({ missing: true })
        await ben.call('host', { whom: anna.me })
        expect((await anna.sync()).host).toBe(true)
    })
    it('stays that over a reload, but not after leaving or a long time away', async () => {
        await anna.call('leave')
        expect((await ben.sync()).host).toBe(false)
        const again = person('anna2', anna.ip, id('key-anna'))
        await again.call('join')
        expect((await again.sync()).host).toBe(true)
        await again.call('leave', { bye: true })
        expect([(await ben.sync()).host, (await cleo.sync()).host]).toEqual([true, false])
        await age(ben.me, '9 minutes')
        expect((await cleo.sync()).host).toBe(false)
        await age(ben.me, '11 minutes')
        expect((await cleo.sync()).host).toBe(true)
        // The tab was closed, and that is long ago
        await ben.call('join')
        await cleo.call('leave')
        expect((await ben.sync()).host).toBe(false)
        await db.query(`update live_rooms set host_left = now() - interval '11 minutes' where id = $1`, [room])
        expect((await ben.sync()).host).toBe(true)
    })
    it('sends someone away who cannot come back', async () => {
        await cleo.call('join')
        const kicked = await ben.call('kick', { whom: cleo.me })
        expect(kicked).toMatchObject({ status: 200, address: true })
        expect((await ben.sync()).people).toEqual([])
        expect(await cleo.sync({ entries: [entry('c:9')] })).toMatchObject({ status: 410, why: 'left' })
        for (const p of [cleo, person('cleo2', '9.9.9.9', id('key-cleo')), person('other', cleo.ip), person('bare', cleo.ip, undefined)]) expect(await p.call('join')).toMatchObject({ status: 403, why: 'kicked' })
        expect((await person('dora', '4.4.4.4').call('join')).status).toBe(200)
        expect((await db.query('select mark from live_bans')).rows.join()).not.toContain(cleo.ip)
        // Another room has nothing to do with that
        expect((await call({ op: 'create', room: id('elsewhere'), me: cleo.me, key: id('key-cleo'), name: '', doc: 'D' }, { 'x-forwarded-for': cleo.ip })).status).toBe(200)
    })
    it('does not lock out everyone behind the same address as the host', async () => {
        const near = person('near', ben.ip)
        await near.call('join')
        expect(await ben.call('kick', { whom: near.me })).toMatchObject({ address: false })
        expect((await near.call('join')).status).toBe(403)
        expect((await person('near2', ben.ip).call('join')).status).toBe(200)
        expect((await person('ben2', ben.ip, id('key-ben')).call('join')).status).toBe(200)
        expect(await ben.call('kick', { whom: ben.me })).toMatchObject({ status: 400 })
    })
    it('keeps out a program that has no key, also from the address of the host or an unknown one', async () => {
        for (const ip of [ben.ip, '']) {
            if (!ip) {
                const elsewhere = person('app0', '8.8.8.8', undefined)
                expect((await elsewhere.call('join')).status).toBe(200)
                await elsewhere.call('leave')
            }
            const first = person('app1' + ip, ip, undefined)
            expect((await first.call('join')).status).toBe(200)
            expect(await ben.call('kick', { whom: first.me })).toMatchObject({ address: false, app: true })
            // It takes a new name each time
            expect(await person('app2' + ip, ip, undefined).call('join')).toMatchObject({ status: 403, why: 'kicked' })
            const browser = person('web' + ip, ip)
            expect((await browser.call('join')).status).toBe(200)
            await browser.call('leave', { bye: true })
        }
        // Where the last one came from is unknown, so it could be this one
        expect((await person('app3', '8.8.8.8', undefined).call('join')).status).toBe(403)
    })
    it('does not go by an address that changes all the time', async () => {
        const at = (ip: string) => ({ ...person('roam', ip), me: id('roam') })
        await at('7.7.7.1').call('join')
        await at('7.7.7.1').sync()
        await at('7.7.7.2').sync()
        await at('7.7.7.1').sync()
        expect(await ben.call('kick', { whom: id('roam') })).toMatchObject({ address: false, app: false })
        expect((await at('7.7.7.3').call('join')).status).toBe(403)
        const stranger = person('stranger', '7.7.7.1')
        expect((await stranger.call('join')).status).toBe(200)
        await stranger.call('leave')
    })
    it('looks past the proxy for the address', async () => {
        const headers = (proxy: string) => ({ 'x-vercel-forwarded-for': proxy, 'x-real-ip': proxy, 'x-forwarded-for': proxy, 'cf-connecting-ip': '1.2.3.4' })
        expect(addressOf(new Headers(headers('9.0.0.1')), room)).toBe(addressOf(new Headers(headers('9.0.0.2')), room))
        const r = await call({ op: 'address', room }, { ...headers('9.0.0.1'), 'x-secret-client': 'password' })
        expect(Object.keys(r.seen).sort()).toEqual(['cf-connecting-ip', 'x-forwarded-for', 'x-real-ip', 'x-vercel-forwarded-for'])
        expect(r.used).toBe(r.seen['cf-connecting-ip'])
        expect(JSON.stringify(r)).not.toContain('1.2.3.4')
    })
    it('takes the addresses of one home as one', () => {
        const at = (ip: string) => addressOf(new Headers({ 'x-real-ip': ip }), room)
        expect(at('2001:db8:1:2::5')).toBe(at('2001:0db8:1:2:aaaa:bbbb:cccc:dddd'))
        expect(at('2001:db8:1:2::5')).not.toBe(at('2001:db8:1:3::5'))
        expect(at('::ffff:1.2.3.4')).toBe(at('1.2.3.4'))
        expect(at('1.2.3.4')).not.toBe(at('1.2.3.5'))
        expect(addressOf(new Headers(), room)).toBe(null)
    })
})
