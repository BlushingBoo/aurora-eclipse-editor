import { createHash } from 'node:crypto'

/**
 * Keeps shared charts for "Chart together". Two to eight people send their edits here
 * and ask what the others did, over plain HTTP, since the host promises no open connections.
 *
 * Everything lies in the app's Postgres database (`DATABASE_URL`, see cursor-app.json),
 * because no two calls need to reach the same server. The tables make themselves.
 * Whoever has the link of a room may edit in it. Songs never come through here.
 *
 * One of them is the host: whoever shared the chart, until the role is handed over. Only
 * the host changes the song and sends people away. `me` is known to everybody in a room,
 * so the editor also sends a `key` that it tells nobody else and keeps over a reload.
 * Programs without one, such as MMW4A 5.2.0, are known by `me` alone.
 */
export const SLOTS = 8
const MAX_BODY = 3_000_000
const MAX_ROOMS = 2000
/** A host who is away for longer than this is replaced, so that someone can change the song. */
const HOST_AWAY = '10 minutes'
/** So many of the latest edits stay after their result was saved, to recognize ones that are sent twice. */
const KEEP = 200
const PAGE = 300

const TABLES = `
create table if not exists live_rooms (
    id text primary key, name text not null, base text not null, base_seq bigint not null default 0,
    seq bigint not null default 0, used timestamptz not null default now());
create table if not exists live_entries (
    room text not null references live_rooms on delete cascade, seq bigint not null, id text not null, body text not null,
    primary key (room, seq), unique (room, id));
create table if not exists live_people (
    room text not null references live_rooms on delete cascade, me text not null, slot int not null, here text not null default '{}',
    at timestamptz not null default now(), primary key (room, me), unique (room, slot));
create table if not exists live_mail (
    n bigserial primary key, room text not null references live_rooms on delete cascade, whom text not null, sender text not null, body text not null);
create index if not exists live_mail_whom on live_mail (room, whom);
alter table live_rooms add column if not exists host text;
alter table live_rooms add column if not exists host_left timestamptz;
alter table live_people add column if not exists who text;
alter table live_people add column if not exists addr text;
create table if not exists live_bans (
    room text not null references live_rooms on delete cascade, mark text not null, primary key (room, mark));
`
/** Made when something is missing: on the first call ever, and on the first one after an update. */
const makeTables = async (db) => {
    for (const s of TABLES.split(';'))
        if (s.trim())
            try {
                await db.query(s)
            } catch (e) {
                // Another call is making the same at this moment
                if (!['23505', '42P07', '42701', '40P01'].includes(e?.code)) throw e
            }
}

let pool
/** Tests and the development server put their own database here. */
export const useDatabase = (query) => (pool = { query })
const database = async () => {
    if (pool) return pool
    const url = globalThis.process?.env?.DATABASE_URL
    if (!url) return
    const { default: pg } = await import('pg')
    pool = new pg.Pool({ connectionString: url, max: 2, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000 })
    // A connection that the database closed while nobody used it is no reason to crash
    pool.on('error', () => {})
    return pool
}

const reply = (status, body) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-aurora-live': '1', 'x-content-type-options': 'nosniff' } })
class Refusal extends Error {
    constructor(status, why) {
        super(why)
        this.status = status
    }
}
const need = (ok) => {
    if (!ok) throw new Refusal(400, 'bad')
}
const isId = (s) => typeof s === 'string' && /^[\w-]{8,64}$/.test(s)
const isText = (s, max) => typeof s === 'string' && s.length <= max

const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 24)
/** What someone is known by here. Nobody else gets to see it, unless it is only `me`. */
const whoIs = ({ me, key }) => {
    need(isId(me) && (key === undefined || isId(key)))
    return key === undefined ? me : 'k:' + key
}
/**
 * Behind a proxy, Vercel puts the address of that proxy into its own headers and into `x-forwarded-for`,
 * and it is another one from call to call. What the proxy says itself comes first.
 */
const ADDRESS = ['cf-connecting-ip', 'true-client-ip', 'x-forwarded-for', 'x-vercel-forwarded-for', 'x-real-ip']
/** Where a call comes from, made unreadable and different in every room. Homes get a whole range of IPv6 addresses, so only its first half counts. */
export const addressOf = (headers, room, names = ADDRESS) => {
    let ip = (names.map((n) => headers.get(n)).find(Boolean) ?? '').split(',')[0].trim().toLowerCase().replace(/^::ffff:(?=\d+\.)/, '')
    if (ip.includes(':')) {
        const [a, b] = ip.split('::').map((x) => x.split(':').filter(Boolean))
        ip = (b ? [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b] : a).slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':')
    }
    return ip ? hash(`${room} ${ip}`) : null
}

/**
 * A program without a key has a new name each time it joins, so only its address can keep it out. Unlike a
 * whole address this can be the one of the host too: browsers from there have keys. If nobody can tell the
 * address, it goes for all such programs.
 */
const keyless = (addr) => 'app:' + (addr ?? '')

/** Free places are found and taken in one go. When two people take the same one, the later tries again. */
const takeSlot = async (db, room, me, who, addr) => {
    await db.query(`delete from live_people where room = $1 and at < now() - interval '1 hour'`, [room])
    for (let i = 0; i < 4; i++)
        try {
            const { rows } = await db.query(
                `insert into live_people (room, me, who, addr, slot)
                 select $1, $2, $3, $4, s from generate_series(0, ${SLOTS - 1}) s
                 where not exists (select 1 from live_people p where p.room = $1 and p.slot = s) order by s limit 1
                 returning slot`, [room, me, who, addr])
            if (!rows.length) throw new Refusal(409, 'full')
            return rows[0].slot
        } catch (e) {
            if (e.code !== '23505') throw e
        }
    throw new Refusal(409, 'full')
}
const entriesAfter = async (db, room, since) => {
    const { rows } = await db.query(`select seq, id, body from live_entries where room = $1 and seq > $2 order by seq limit ${PAGE}`, [room, since])
    // Many big edits at once come in several parts
    let size = 0
    const some = rows.filter((r, i) => (size += r.body.length) < MAX_BODY || !i)
    return some.map((r) => ({ seq: Number(r.seq), id: r.id, change: JSON.parse(r.body) }))
}

const append = async (db, room, entries) => {
    if (!entries.length) return
    try {
        // One statement, and the row of the room is locked in it: numbers never appear out of order
        await db.query(
            `with fresh as (
                 select i.id, i.body, row_number() over (order by i.n) as k from unnest($2::text[], $3::text[]) with ordinality i(id, body, n)
                 where not exists (select 1 from live_entries e where e.room = $1 and e.id = i.id)),
             room as (update live_rooms set seq = seq + (select count(*) from fresh), used = now() where id = $1 returning seq)
             insert into live_entries (room, seq, id, body)
             select $1, room.seq - (select count(*) from fresh) + fresh.k, fresh.id, fresh.body from fresh, room`,
            [room, entries.map((e) => e.id), entries.map((e) => JSON.stringify(e.change))])
    } catch (e) {
        // The same edits came twice at the same moment. The next call sorts it out
        if (e.code !== '23505') throw e
    }
}
const areEntries = (list) => Array.isArray(list) && list.length <= PAGE && list.every((e) => isText(e?.id, 80) && e.change && typeof e.change === 'object')

/** The song is the host's, and so is which chart it is. An edit keeps its place even without one, as its sender waits for it to come back. */
const forGuests = (entries) =>
    entries.map((e) => {
        if (!('song' in e.change) && !('chart' in e.change)) return e
        const { song, chart, ...change } = e.change
        return { id: e.id, change }
    })
/** Who is there, and who of them is the host. Someone else takes over from one who left for good. */
const peopleIn = async (db, room, { host, away }) => {
    const { rows } = await db.query(
        `select me, slot, here, coalesce(who, me) as who, at > now() - interval '20 seconds' as present
         from live_people where room = $1 and at > now() - interval '${HOST_AWAY}' order by slot`, [room])
    const present = rows.filter((p) => p.present)
    if (!present.length || rows.some((p) => p.who === host) || (host && !away)) return { present, host }
    const next = present[0].who
    const took = await db.query('update live_rooms set host = $2, host_left = null where id = $1 and host is not distinct from $3 returning id', [room, next, host])
    return { present, host: took.rows.length ? next : host }
}
const needHost = async (db, room, who) => {
    const { rows } = await db.query('select 1 from live_rooms where id = $1 and host = $2', [room, who])
    if (!rows.length) throw new Refusal(403, 'host')
}
const find = async (db, room, me) => (await db.query('select coalesce(who, me) as who, addr from live_people where room = $1 and me = $2', [room, me])).rows[0]

const OPS = {
    async create(db, { room, me, key, name, doc }, headers) {
        const who = whoIs({ me, key })
        need(isId(room) && isText(name, 200) && isText(doc, MAX_BODY))
        await db.query(`delete from live_rooms where used < now() - interval '7 days'`)
        const { rows } = await db.query('select count(*)::int as n from live_rooms')
        if (rows[0].n >= MAX_ROOMS) throw new Refusal(503, 'busy')
        await db.query('insert into live_rooms (id, name, base, host) values ($1, $2, $3, $4)', [room, name, doc, who])
        return { slot: await takeSlot(db, room, me, who, addressOf(headers, room)) }
    },
    async join(db, { room, me, key }, headers) {
        const who = whoIs({ me, key })
        need(isId(room))
        const addr = addressOf(headers, room)
        const { rows } = await db.query(
            `update live_rooms set used = now() where id = $1
             returning name, base, base_seq, host is distinct from $2 and exists (select 1 from live_bans b where b.room = $1 and b.mark = any($3::text[])) as banned`, [room, who, [who, addr, ...(key === undefined ? [keyless(addr), keyless()] : [])].filter(Boolean)])
        if (!rows.length) throw new Refusal(404, 'gone')
        if (rows[0].banned) throw new Refusal(403, 'kicked')
        return { slot: await takeSlot(db, room, me, who, addr), name: rows[0].name, doc: rows[0].base, seq: Number(rows[0].base_seq) }
    },
    /** Hands in edits, says where one is, and asks what is new. */
    async sync(db, { room, me, key, since, entries = [], here, mail = [] }, headers) {
        const who = whoIs({ me, key })
        need(isId(room) && Number.isSafeInteger(since) && areEntries(entries) && Array.isArray(mail) && mail.length <= 8)
        const place = JSON.stringify(here ?? {})
        need(place.length < 6000)
        const mine = await db.query(
            // An address that changes from call to call says nothing about who it is, and would keep out the wrong people
            `update live_people p set at = now(), here = $3, addr = case when p.addr = $5 then p.addr end from live_rooms r
             where p.room = $1 and p.me = $2 and coalesce(p.who, p.me) = $4 and r.id = p.room returning r.host = $4 as host`, [room, me, place, who, addressOf(headers, room)])
        // Away for so long that the place went to someone else, or sent away
        if (!mine.rows.length) throw new Refusal(410, 'left')
        await append(db, room, mine.rows[0].host ? entries : forGuests(entries))
        // For whoever joins from now on
        const name = entries.findLast((e) => e.change.chart)?.change.chart.name
        if (mine.rows[0].host && isText(name, 200)) await db.query('update live_rooms set name = $2 where id = $1', [room, name])
        for (const m of mail) {
            need(isId(m?.to) && isText(m.body, 40_000))
            await db.query('insert into live_mail (room, whom, sender, body) values ($1, $2, $3, $4)', [room, m.to, me, m.body])
        }
        const { rows } = await db.query(
            `select base_seq, seq, host, host_left is null or host_left < now() - interval '${HOST_AWAY}' as away from live_rooms where id = $1`, [room])
        if (!rows.length) throw new Refusal(404, 'gone')
        const [first, last] = [Number(rows[0].base_seq), Number(rows[0].seq)]
        const { present, host } = await peopleIn(db, room, rows[0])
        const post = await db.query('delete from live_mail where room = $1 and whom = $2 returning n, sender, body', [room, me])
        const out = {
            entries: await entriesAfter(db, room, since), last, long: last - first > KEEP * 2, host: host === who,
            // `id` stays the same when someone loads the page again
            people: present.filter((p) => p.me !== me).map((p) => ({ me: p.me, id: hash(`${room} ${p.who}`), slot: p.slot, host: p.who === host, here: JSON.parse(p.here) })),
            mail: post.rows.sort((a, b) => Number(a.n) - Number(b.n)).map((m) => ({ from: m.sender, body: m.body })),
        }
        // Edits that old are gone, so there is no way but to start from the saved chart
        if (since < first - KEEP) throw new Refusal(410, 'left')
        return out
    },
    /** Saves the chart as it is after edit number `seq`, so that nobody who joins has to go through all of them. */
    async save(db, { room, me, key, seq, doc }) {
        const who = whoIs({ me, key })
        need(isId(room) && Number.isSafeInteger(seq) && isText(doc, MAX_BODY))
        const { rows } = await db.query(
            `update live_rooms set base = $3, base_seq = $2 where id = $1 and base_seq < $2 and seq >= $2
             and exists (select 1 from live_people where room = $1 and me = $4 and coalesce(who, me) = $5) returning id`, [room, seq, doc, me, who])
        if (rows.length) await db.query('delete from live_entries where room = $1 and seq <= $2', [room, seq - KEEP])
        return {}
    },
    /** Gives the place back. The page may be closing, so the last edits can come along. With `bye` it is for good, and not just a reload. */
    async leave(db, { room, me, key, entries = [], bye }) {
        const who = whoIs({ me, key })
        need(isId(room) && areEntries(entries))
        const { rows } = await db.query(
            `delete from live_people p using live_rooms r where p.room = $1 and p.me = $2 and coalesce(p.who, p.me) = $3 and r.id = p.room returning r.host = $3 as host`, [room, me, who])
        if (!rows.length) return {}
        const { host } = rows[0]
        await append(db, room, host ? entries : forGuests(entries))
        // Without a key nobody would be recognized when coming back
        if (host) await db.query(bye || !key ? 'update live_rooms set host = null, host_left = null where id = $1' : 'update live_rooms set host_left = now() where id = $1', [room])
        return {}
    },
    /** The host hands the role to someone else. */
    async host(db, { room, me, key, whom }) {
        const who = whoIs({ me, key })
        need(isId(room) && isId(whom))
        await needHost(db, room, who)
        const next = await find(db, room, whom)
        if (!next) return { missing: true }
        await db.query('update live_rooms set host = $2, host_left = null where id = $1 and host = $3', [room, next.who, who])
        return {}
    },
    /** To find out which headers tell the address on a host: what the caller's own look like, unreadable. */
    async address(db, { room }, headers) {
        need(isId(room))
        const names = [...headers.keys()].filter((n) => /ip|for|addr|client/.test(n) && /^[\da-f.:, ]+$/i.test(headers.get(n)))
        return { used: addressOf(headers, room), seen: Object.fromEntries(names.map((n) => [n, addressOf(headers, room, [n])])) }
    },
    /** The host sends someone away, who cannot come back while the room exists. */
    async kick(db, { room, me, key, whom }) {
        const who = whoIs({ me, key })
        need(isId(room) && isId(whom) && whom !== me)
        await needHost(db, room, who)
        const [one, self] = [await find(db, room, whom), await find(db, room, me)]
        if (!one || one.who === who) return { missing: true }
        // Two in one home, or a server that does not say where calls come from: then it would hit the host as well
        const address = !!one.addr && one.addr !== self?.addr
        const app = !one.who.startsWith('k:')
        await db.query('insert into live_bans (room, mark) select $1, m from unnest($2::text[]) m on conflict do nothing', [room, [one.who, ...(address ? [one.addr] : []), ...(app ? [keyless(one.addr)] : [])]])
        const gone = await db.query('delete from live_people where room = $1 and coalesce(who, me) = $2 returning me', [room, one.who])
        await db.query('delete from live_mail where room = $1 and sender = any($2::text[])', [room, gone.rows.map((p) => p.me)])
        return { address, app }
    },
}

export async function POST(request) {
    const site = request.headers.get('sec-fetch-site')
    if (site && site !== 'same-origin') return reply(403, { why: 'site' })
    try {
        const text = await request.text()
        if (text.length > MAX_BODY * 1.2) return reply(413, { why: 'large' })
        let body
        try {
            body = JSON.parse(text)
        } catch {
            return reply(400, { why: 'bad' })
        }
        const op = Object.hasOwn(OPS, body?.op) && OPS[body.op]
        if (!op) return reply(400, { why: 'bad' })
        const db = await database()
        if (!db) return reply(501, { why: 'database' })
        try {
            return reply(200, await op(db, body, request.headers))
        } catch (e) {
            // A table or a column that is not there yet
            if (e?.code !== '42P01' && e?.code !== '42703') throw e
            await makeTables(db)
            return reply(200, await op(db, body, request.headers))
        }
    } catch (e) {
        if (e instanceof Refusal) return reply(e.status, { why: e.message })
        console.error('live', e)
        return reply(500, { why: 'server' })
    }
}
