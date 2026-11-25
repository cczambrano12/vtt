import { useCallback } from 'react'
import { currentLanguage, useLanguageStore, type Language } from './core'
import { messages } from './messages'

export { LANGUAGES, localeTag, useLanguageStore, type Language } from './core'

type Messages = typeof messages
export type MessageKey = keyof Messages
type Value<K extends MessageKey> = Messages[K]['en']
type Args<K extends MessageKey> = Value<K> extends (params: infer P) => string ? [P] : []

export function translate<K extends MessageKey>(
  language: Language,
  key: K,
  ...args: Args<K>
): string {
  const value = messages[key][language] as string | ((params: unknown) => string)
  return typeof value === 'function' ? value(args[0]) : value
}

/** For code outside React (the Pixi stage, the socket): the language right now. */
export function t<K extends MessageKey>(key: K, ...args: Args<K>): string {
  return translate(currentLanguage(), key, ...args)
}

/** Whether a message exists, for keys built at runtime (conditions, error codes). */
export const hasMessage = (key: string): key is MessageKey => key in messages

/** In components: re-renders when the language changes. */
export function useT() {
  const language = useLanguageStore((state) => state.language)
  return useCallback(
    <K extends MessageKey>(key: K, ...args: Args<K>) => translate(language, key, ...args),
    [language],
  )
}

export const useLanguage = () => useLanguageStore((state) => state.language)

/** A key built at runtime; falls back to `fallback` (or the key) when unknown. */
export function tKey(key: string, fallback = key): string {
  return hasMessage(key) ? (translate(currentLanguage(), key) as string) : fallback
}
