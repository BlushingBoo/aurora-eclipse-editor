import { Readable } from 'node:stream'
import { defineConfig, type Connect } from 'vite'
// @ts-expect-error plain JavaScript, so that hosts can run it as it is
import { GET } from './api/sonolus.js'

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

// Relative base so the built site works from any host or subfolder.
export default defineConfig({
    base: './',
    build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
    worker: { format: 'es' },
    plugins: [{
        name: 'sonolus-relay',
        configureServer: (s) => void s.middlewares.use(relay),
        configurePreviewServer: (s) => void s.middlewares.use(relay),
    }],
})
