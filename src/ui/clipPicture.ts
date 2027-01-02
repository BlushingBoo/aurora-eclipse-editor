import type { Clip } from '../editor/clip'
import { Editor } from '../editor/editor'
import { isTiming, newScore, Score } from '../model/types'
import { TimelineView } from '../timeline/view'

/** As large as MMW4A's. */
export const [PICTURE_WIDTH, PICTURE_HEIGHT] = [420, 240]
let view: TimelineView | undefined

/** What a copied pattern looks like where it starts in a chart, without everything else there. */
export const clipPicture = async (clip: Clip, score: Score = newScore(), tick = 0) => {
    view ??= new TimelineView(document.createElement('canvas'), new Editor())
    const { editor } = view
    const objs = new Map([...score.objs].filter(([, o]) => isTiming(o)))
    for (const o of clip.objs) objs.set(o.id, { ...o, tick: o.tick + tick, layer: 0 })
    editor.load({ ...score, layers: score.layers.slice(0, 1), objs, holds: new Map(clip.holds.map((h, i) => [i + 1, h])) }, '')
    return view.snapshot(PICTURE_WIDTH, PICTURE_HEIGHT, tick, tick + Math.max(...clip.objs.map((o) => o.tick)))
}
