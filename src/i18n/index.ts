import { settings } from '../store/settings'
import en from './en.json'
import { WEB } from './web'

export const LANGUAGES = [
    ['en', 'English'], ['es', 'Español'], ['ja', '日本語'], ['ko', '한국어'], ['ru', 'Русский'], ['tr', 'Türkçe'], ['vi', 'Tiếng Việt'],
] as const
type Lang = (typeof LANGUAGES)[number][0]

const base = en as Record<string, string>
let strings = base
let index = 0

export const loadLanguage = async () => {
    const wanted = [settings.language, ...navigator.languages].map((l) => l.slice(0, 2))
    const lang = (wanted.find((l) => LANGUAGES.some(([c]) => c === l)) ?? 'en') as Lang
    index = LANGUAGES.findIndex(([c]) => c === lang)
    const files = import.meta.glob<{ default: Record<string, string> }>('./*.json')
    strings = lang === 'en' ? base : (await files[`./${lang}.json`]()).default
    document.documentElement.lang = lang
    return lang
}

export const t = (key: string): string => WEB[key]?.[index] ?? strings[key] ?? base[key] ?? key
