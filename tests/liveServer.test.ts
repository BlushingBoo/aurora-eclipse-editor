import { PGlite } from '@electric-sql/pglite'
import { beforeAll, describe, expect, it } from 'vitest'
// @ts-expect-error plain JavaScript
import { POST, SLOTS, useDatabase } from '../api/live.js'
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
        expect((await sync(a, 2)).people).toEqual([{ me: b, slot: 1, here: { tick: 5 } }])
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
