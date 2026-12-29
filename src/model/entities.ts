/** Raw shape of the JSON inside a chart file. */
export interface DataItem {
    name: string
    value?: unknown
    ref?: string
}

export interface Entity {
    archetype: string
    name?: string
    data?: DataItem[] | unknown[]
    [key: string]: unknown
}

export interface LevelData {
    bgmOffset: number
    entities: Entity[]
}

export const item = (e: Entity, name: string): DataItem | undefined =>
    (e.data as DataItem[] | undefined)?.find((d) => d && d.name === name)

export const num = (e: Entity, name: string, def: number) => {
    const v = item(e, name)?.value
    return typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'boolean' ? +v : def
}

export const ref = (e: Entity, name: string) => {
    const d = item(e, name)
    return d?.ref ?? (typeof d?.value === 'string' ? d.value : '')
}

/** Flags are written as `value: 1`, but old files also carry bare names. */
export const flag = (e: Entity, name: string) => {
    const d = item(e, name)
    return !!d && (d.value === undefined || !!d.value)
}

export const gunzip = async (bytes: Blob) => {
    const head = new Uint8Array(await bytes.slice(0, 2).arrayBuffer())
    if (head[0] !== 0x1f || head[1] !== 0x8b) return bytes.text()
    return new Response(bytes.stream().pipeThrough(new DecompressionStream('gzip'))).text()
}

export const gzip = async (text: string) =>
    new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).blob()
