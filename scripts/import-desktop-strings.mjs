// Converts MMW4A's res/i18n/*.csv into JSON for the web app.
// Usage: node scripts/import-desktop-strings.mjs <path to res/i18n>
import { readFileSync, writeFileSync } from 'node:fs'

const [dir] = process.argv.slice(2)

// Parts of MMW4A 5.0.2's translations were UTF-8 that got read as Windows-1252
// and saved again. Turning the characters back into bytes repairs them.
const CP1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ'
const repair = (text) => {
    let out = text
    for (let round = 0; round < 3 && /[ÃÂÄÅÆÐÑáâãäåæçèéêëìí]/.test(out); round++) {
        const bytes = []
        for (const c of out) {
            const code = c.codePointAt(0)
            const high = CP1252.indexOf(c)
            if (high >= 0) bytes.push(0x80 + high)
            else if (code < 256) bytes.push(code)
            else return out
        }
        try {
            out = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes))
        } catch {
            return out
        }
    }
    return out
}
for (const code of ['en', 'es', 'ja', 'kr', 'ru', 'tr', 'vi']) {
    const out = {}
    for (const raw of readFileSync(`${dir}/${code}.csv`, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
        // Not trim(): a no-break space can be half of a garbled letter
        const line = raw.replace(/^[ \t]+|[ \t]+$/g, '')
        const comma = line.indexOf(',')
        if (!line || line.startsWith('#') || comma < 1) continue
        out[line.slice(0, comma)] ??= repair(line.slice(comma + 1).replace(/^[ \t]+/, ''))
    }
    writeFileSync(new URL(`../src/i18n/${code === 'kr' ? 'ko' : code}.json`, import.meta.url), JSON.stringify(out, null, 1) + '\n')
}
