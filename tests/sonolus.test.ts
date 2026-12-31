import { afterEach, describe, expect, it, vi } from 'vitest'
// @ts-expect-error plain JavaScript
import { GET } from '../api/sonolus.js'
import { checkChart, editorLink, parseLink, parseMask, readInfo } from '../src/store/sonolus'

const link = parseLink('https://coconut.sonolus.com/aurora-eclipse/levels/coconut-aurora-eclipse-147')!
describe('level links', () => {
    it('are read in every form', () => {
        const info = 'https://coconut.sonolus.com/aurora-eclipse/sonolus/levels/coconut-aurora-eclipse-147'
        expect(link).toEqual({ base: 'https://coconut.sonolus.com/aurora-eclipse', name: 'coconut-aurora-eclipse-147', info })
        for (const s of [
            ' https://coconut.sonolus.com/aurora-eclipse/levels/coconut-aurora-eclipse-147/?a=1#b ',
            'https://open.sonolus.com/coconut.sonolus.com/aurora-eclipse/levels/coconut-aurora-eclipse-147',
            'sonolus://coconut.sonolus.com/aurora-eclipse/levels/coconut-aurora-eclipse-147',
            'coconut.sonolus.com/aurora-eclipse/sonolus/levels/coconut-aurora-eclipse-147',
        ]) expect(parseLink(s)?.info).toBe(info)
        expect(parseLink('http://localhost:8080/levels/a')?.info).toBe('http://localhost:8080/sonolus/levels/a')
        for (const s of ['', 'hello', 'https://coconut.sonolus.com/aurora-eclipse', 'https://x.com/levels/']) expect(parseLink(s)).toBeUndefined()
    })
    it('become links to the editor and back', () => {
        const page = 'https://editor.example/sub/'
        expect(editorLink(link, page)).toBe('https://editor.example/sub/?level=147')
        const other = parseLink('https://other.sonolus.com/x/levels/a%20b&c')!
        for (const l of [link, other]) expect(parseLink(new URL(editorLink(l, page)).searchParams.get('level')!)).toEqual(l)
        expect(parseLink('147')).toEqual(link)
    })
    it('lead to the files of the level', () => {
        const item = { title: 'Xevel', artists: 'Tatsh', author: '##:Someone#265137', rating: 30, bgm: { url: 'https://cdn.sonolus.com/b' }, data: { url: '/repo/d' }, cover: { url: 'c' }, useBackground: { useDefault: true } }
        expect(readInfo(JSON.stringify({ item }), link)).toEqual({
            title: 'Xevel', artists: 'Tatsh', author: 'Someone', rating: '30', bgm: 'https://cdn.sonolus.com/b', data: 'https://coconut.sonolus.com/repo/d', cover: 'https://coconut.sonolus.com/aurora-eclipse/c', background: undefined,
        })
        for (const s of ['', '{}', '{"item":{"title":"a"}}']) expect(() => readInfo(s, link)).toThrow()
    })
    it('come with background colors', () => {
        expect(parseMask('#0008')).toEqual({ color: '#000000', alpha: 136 / 255 })
        expect(parseMask('rgba(255, 0, 16, 0.5)')).toEqual({ color: '#ff0010', alpha: 0.5 })
        expect(parseMask('red')).toBeUndefined()
    })
    it('must be Aurora charts', async () => {
        await checkChart(new Blob(['{"entities":[{"archetype":"TapNote"}]}']))
        for (const s of ['{"entities":[{"archetype":"SlideStart"}]}', '[]', 'x']) await expect(checkChart(new Blob([s]))).rejects.toThrow()
    })
})

describe('relay', () => {
    afterEach(() => void vi.unstubAllGlobals())
    const ask = (url: string, headers: Record<string, string> = { 'sec-fetch-site': 'same-origin' }): Promise<Response> => GET(new Request('https://editor.example/api/sonolus?url=' + encodeURIComponent(url), { headers }))
    it('only reaches Sonolus servers', async () => {
        const seen = vi.fn(async () => new Response('hi', { headers: { 'content-type': 'text/html', 'set-cookie': 'a=1' } }))
        vi.stubGlobal('fetch', seen)
        for (const u of ['https://example.com/', 'http://coconut.sonolus.com/a', 'https://sonolus.com.evil.net/', 'https://evilsonolus.com/', 'https://127.0.0.1/', 'https://a@coconut.sonolus.com/', 'https://coconut.sonolus.com:8443/', 'file:///etc/passwd', ''])
            expect((await ask(u)).status, u).toBe(400)
        expect(seen).not.toHaveBeenCalled()
        expect((await ask('https://coconut.sonolus.com/a', { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
        const r = await ask('https://coconut.sonolus.com/a')
        expect([r.status, await r.text(), r.headers.get('content-type'), r.headers.get('set-cookie'), r.headers.get('x-sonolus-relay')]).toEqual([200, 'hi', 'application/octet-stream', null, '1'])
    })
    it('does not follow redirects off the list', async () => {
        const go = (to: string) => vi.stubGlobal('fetch', vi.fn(async (u: URL) => (u.pathname === '/a' ? new Response(null, { status: 302, headers: { location: to } }) : new Response('ok'))))
        go('http://169.254.169.254/x')
        expect((await ask('https://coconut.sonolus.com/a')).status).toBe(502)
        go('https://coconut-tree.sonolus.com/b')
        expect(await (await ask('https://coconut.sonolus.com/a')).text()).toBe('ok')
    })
})
