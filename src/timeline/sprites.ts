import { settings } from '../store/settings'

export const RES = import.meta.env.BASE_URL + 'res/'
const cache = new Map<string, HTMLImageElement>()
const listeners = new Set<() => void>()
export const onSprite = (fn: () => void) => void listeners.add(fn)

const ready = (i: HTMLImageElement) => (i.complete && i.naturalWidth ? i : undefined)
/** Loads on first use; returns nothing until the picture is there. */
export const image = (path: string) => {
    let i = cache.get(path)
    if (!i) {
        i = new Image()
        i.onload = () => listeners.forEach((l) => l())
        i.src = path.startsWith('blob:') ? path : RES + path
        cache.set(path, i)
    }
    return ready(i)
}

export const NOTESKINS = ['Aurora', 'Legacy', 'Transparence', 'TranspARROWS', 'TRIsparence', 'WhiteVoidA', 'WhiteVoidB', 'WhiteVoidC', 'WhiteVoidD']
export const STAGESKINS = ['Aurora', 'Eclipse']

const SHARED = /^(SFX_|early_|hitbox_|note_|simline_|timeline_(mistake|question|info|speed_addition|opacity|timeskip))/
export const sprite = (name: string, skin = settings.noteskin) =>
    image(`textures/timeline/${SHARED.test(name) ? '' : skin + '/'}${name}.png`)

export const loaded = async (paths: string[]) => {
    await Promise.all(
        paths.map(
            (p) =>
                new Promise<void>((done) => {
                    if (image(p)) return done()
                    const i = cache.get(p)!
                    i.addEventListener('load', () => done(), { once: true })
                    i.addEventListener('error', () => done(), { once: true })
                }),
        ),
    )
}
