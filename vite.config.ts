import { Readable } from 'node:stream'
import { defineConfig, type Connect } from 'vite'
// @ts-expect-error plain JavaScript, so that hosts can run it as it is
import { GET } from './api/sonolus.js'
// @ts-expect-error the same
import { POST, useDatabase } from './api/live.js'

/** Runs the relay for "Load from Sonolus" the way a host would. */
const relay: Connect.NextHandleFunction = (req, res, next) => {
    if (req.method !== 'GET' || !req.url?.startsWith('/api/sonolus?')) return next()
    const headers = Object.entries(req.headers).flatMap(([k, v]): [string, string][] => (typeof v === 'string' ? [[k, v]] : []))
    void (GET(new Request('http://localhost' + req.url, { headers })) as Promise<Response>).then((r) => {
        res.writeHead(r.status, Object.fromEntries(r.headers))
        if (r.body) Readable.fromWeb(r.body as never).on('error', () => res.destroy()).pipe(res)
        else res.end()
    })
}

/** Editing together needs a database. Here it is one that lives in the memory of this process. */
let database: Promise<unknown> | undefined
const live: Connect.NextHandleFunction = (req, res, next) => {
    if (req.method !== 'POST' || req.url !== '/api/live') return next()
    const parts: Buffer[] = []
    req.on('data', (p) => parts.push(p))
    req.on('end', async () => {
        await (database ??= import('@electric-sql/pglite').then(({ PGlite }) => {
            const db = new PGlite()
            useDatabase((sql: string, params: unknown[]) => db.query(sql, params))
        }))
        const headers = Object.entries(req.headers).flatMap(([k, v]): [string, string][] => (typeof v === 'string' && k !== 'content-length' ? [[k, v]] : []))
        const r: Response = await POST(new Request('http://localhost' + req.url, { method: 'POST', body: Buffer.concat(parts), headers }))
        res.writeHead(r.status, Object.fromEntries(r.headers))
        res.end(await r.text())
    })
}

// Relative base so the built site works from any host or subfolder.
export default defineConfig({
    base: './',
    build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
    worker: { format: 'es' },
    plugins: [{
        name: 'functions',
        configureServer: (s) => void s.middlewares.use(relay).use(live),
        configurePreviewServer: (s) => void s.middlewares.use(relay).use(live),
    }],
})
