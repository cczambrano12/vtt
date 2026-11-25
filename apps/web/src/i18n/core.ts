import { create } from 'zustand'

/**
 * Internationalisation without a library: every message is written once, in
 * every language, side by side (`m(en, es)`), so a missing translation is a
 * type error rather than an English string in the Spanish UI. Messages that
 * take values are functions; their parameter types carry over to `t()`.
 */

export const LANGUAGES = ['es', 'en'] as const
export type Language = (typeof LANGUAGES)[number]
export const DEFAULT_LANGUAGE: Language = 'es'

export type Entry<T> = Record<Language, T>

export function m(en: string, es: string): Entry<string>
export function m<P>(
  en: (params: P) => string,
  es: (params: NoInfer<P>) => string,
): Entry<(params: P) => string>
export function m(en: unknown, es: unknown) {
  return { en, es }
}

const STORAGE_KEY = 'vtt.language'

function initialLanguage(): Language {
  try {
    const stored = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (stored && (LANGUAGES as readonly string[]).includes(stored)) return stored as Language
  } catch {
    // Storage blocked (private mode, sandboxed frame): use the default.
  }
  return DEFAULT_LANGUAGE
}

type LanguageState = { language: Language; setLanguage: (language: Language) => void }

export const useLanguageStore = create<LanguageState>((set) => ({
  language: initialLanguage(),
  setLanguage: (language) => {
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, language)
    } catch {
      // Not persisted; still switches for this visit.
    }
    if (typeof document !== 'undefined') document.documentElement.lang = language
    set({ language })
  },
}))

export const currentLanguage = (): Language => useLanguageStore.getState().language

/** BCP 47 tag for Intl formatting. */
export const localeTag = (language: Language = currentLanguage()) =>
  language === 'es' ? 'es-ES' : 'en-GB'
