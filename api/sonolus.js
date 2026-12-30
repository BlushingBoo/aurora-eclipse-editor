/**
 * Fetches public level files for "Load from Sonolus".
 *
 * Sonolus servers do not let other websites read them from a browser, so the
 * editor asks this function, which runs on the editor's own host. On Vercel the
 * file is picked up by itself as /api/sonolus. Any host that can hand it a web
 * Request works too; vite.config.ts does so for `npm run dev` and `npm run preview`.
 *
 * It only reaches the servers below, over https, and only for this site's own
 * pages, so it cannot be used as an open proxy. More servers can be allowed with
 * the SONOLUS_HOSTS environment variable, e.g. "sonolus.example.com,cdn.example.com".
 */
const allowed = (host) => {
    const extra = (globalThis.process?.env?.SONOLUS_HOSTS ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)
    return host === 'sonolus.com' || host.endsWith('.sonolus.com') || extra.includes(host)
}
const target = (text, base) => {
    try {
        const u = new URL(text, base)
        return u.protocol === 'https:' && !u.port && !u.username && allowed(u.hostname) ? u : undefined
    } catch {
        return undefined
    }
}
const reply = (status, body, headers = {}) =>
    // The first header tells the editor that this answer comes from the relay and not from a missing page
    new Response(body, { status, headers: { 'x-sonolus-relay': '1', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', ...headers } })

export async function GET(request) {
    const site = request.headers.get('sec-fetch-site')
    if (site && site !== 'same-origin') return reply(403, 'Only for the editor itself')
    let url = target(new URL(request.url, 'http://localhost').searchParams.get('url') ?? '')
    if (!url) return reply(400, 'This server is not on the list')
    try {
        for (let hop = 0; hop < 4; hop++) {
            const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(50_000), headers: { 'user-agent': 'AuroraEclipseEditor/1.0', accept: '*/*' } })
            if (r.status >= 300 && r.status < 400) {
                url = target(r.headers.get('location') ?? '', url)
                if (!url) return reply(502, 'The server redirected elsewhere')
                continue
            }
            const type = r.headers.get('content-type') ?? ''
            const length = !r.headers.get('content-encoding') && r.headers.get('content-length')
            return reply(r.ok ? 200 : r.status, r.body, {
                // Nothing that comes through here may run as a page of this site
                'content-type': /^(application\/json|audio\/|image\/(png|jpeg|webp|gif))/.test(type) ? type : 'application/octet-stream',
                'content-security-policy': "sandbox; default-src 'none'",
                ...(length ? { 'content-length': length } : {}),
            })
        }
        return reply(502, 'Too many redirects')
    } catch {
        return reply(504, 'The server did not answer')
    }
}
