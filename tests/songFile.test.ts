import { expect, test } from 'vitest'
import { songFileName } from '../src/store/library'

test('downloaded songs get the ending that fits them', async () => {
    const song = (...b: (string | number)[]) => new Blob([new Uint8Array(b.flatMap((x) => (typeof x === 'string' ? [...x].map((c) => c.charCodeAt(0)) : [x])))])
    expect(await songFileName(song('ID3'), 'Song vol. 2')).toBe('Song vol. 2.mp3')
    expect(await songFileName(song(0xff, 0xfb), 'a')).toBe('a.mp3')
    expect(await songFileName(song(0xff, 0xf1), 'a')).toBe('a.aac')
    expect(await songFileName(song('OggS'), '')).toBe('song.ogg')
    expect(await songFileName(song('RIFF'), 'a')).toBe('a.wav')
    expect(await songFileName(song(0, 0, 0, 32, 'ftypM4A '), 'a')).toBe('a.m4a')
    // Names come from other people too, and must not turn into programs
    expect(await songFileName(song('fLaC'), 'a.exe')).toBe('a.exe.flac')
    expect(await songFileName(song('OggS'), 'Mine.MP3')).toBe('Mine.MP3')
})
