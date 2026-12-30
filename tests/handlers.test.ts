import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('no key handler hands back a value, since false cancels the key', () => {
    const files = readdirSync('src', { recursive: true }).map(String).filter((f) => f.endsWith('.ts'))
    const bad = files.flatMap((f) => readFileSync('src/' + f, 'utf8').split('\n').filter((l) => /onkey(down|up|press) ?[=:] ?\([^)]*\) => (?!\{)/.test(l)).map((l) => f + l))
    expect(bad).toEqual([])
})
