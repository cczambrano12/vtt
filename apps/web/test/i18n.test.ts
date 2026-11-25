import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { t, translate, useLanguageStore } from '../src/i18n'
import { DEFAULT_LANGUAGE } from '../src/i18n/core'
import {
  conditionLabel,
  localizeFormulaError,
  localizeServerMessage,
  themeLabel,
} from '../src/i18n/localize'
import { messages } from '../src/i18n/messages'
import { parseFormula, shadowdark } from '@vtt/shared'

describe('i18n', () => {
  beforeEach(() => useLanguageStore.setState({ language: 'es' }))

  it('defaults to Spanish', () => {
    expect(DEFAULT_LANGUAGE).toBe('es')
  })

  it('has every message in both languages, none empty', () => {
    for (const [key, entry] of Object.entries(messages)) {
      for (const language of ['en', 'es'] as const) {
        const value = (entry as Record<string, unknown>)[language]
        const text = typeof value === 'function' ? value(new Proxy({}, { get: () => 'x' })) : value
        expect(typeof text, `${key}.${language}`).toBe('string')
        expect((text as string).length, `${key}.${language}`).toBeGreaterThan(0)
      }
    }
  })

  it('switches language and interpolates values', () => {
    expect(t('tbl.tokens', { n: 1 })).toBe('1 ficha')
    expect(t('tbl.tokens', { n: 3 })).toBe('3 fichas')
    useLanguageStore.setState({ language: 'en' })
    expect(t('tbl.tokens', { n: 3 })).toBe('3 tokens')
    expect(translate('es', 'dice.roll')).toBe('Tirar')
  })

  it('translates server messages by text, then by code, else keeps them', () => {
    expect(localizeServerMessage('That door is closed.')).toBe('Esa puerta está cerrada.')
    expect(localizeServerMessage('letter.webp is corrupted.', 'invalid_archive')).toBe(
      'Ese archivo no es una exportación de campaña válida. (letter.webp is corrupted.)',
    )
    expect(localizeServerMessage('Something new.', 'mystery')).toBe('Something new.')
  })

  it('translates dice formula errors from the shared parser', () => {
    const errorOf = (formula: string) => {
      try {
        parseFormula(formula)
      } catch (error) {
        return (error as Error).message
      }
      throw new Error(`${formula} parsed`)
    }
    expect(localizeFormulaError(errorOf('0d6'))).toBe('Tira al menos un dado.')
    expect(localizeFormulaError(errorOf('banana'))).toMatch(/^No se entiende «/)
  })

  it('names every Shadowdark condition', () => {
    for (const condition of shadowdark.conditions) {
      expect(conditionLabel(condition.key, '?')).not.toBe('?')
    }
  })

  it('names every dice colour, with distinct ids and colours', () => {
    for (const theme of shadowdark.diceThemes) {
      expect(themeLabel(theme.id, '?'), theme.id).not.toBe('?')
    }
    const ids = shadowdark.diceThemes.map((theme) => theme.id)
    const colors = shadowdark.diceThemes.map((theme) => theme.color)
    expect(new Set(ids).size).toBe(ids.length)
    expect(new Set(colors).size).toBe(colors.length)
  })

  // Guard: a new server error message without a Spanish translation fails here.
  it('has a translation for every message the server sends', () => {
    const root = path.resolve(__dirname, '../../server/src')
    const files: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name)
        if (statSync(full).isDirectory()) walk(full)
        else if (full.endsWith('.ts')) files.push(full)
      }
    }
    walk(root)
    const pattern =
      /(?:AppError\(\s*\d+,|IntentError\(|fail\(|IdentityError\()\s*'[a-z_]+',\s*'([^']+)'/g
    const missing = new Set<string>()
    for (const file of files) {
      for (const match of readFileSync(file, 'utf8').matchAll(pattern)) {
        if (!(`srv.${match[1]}` in messages)) missing.add(match[1]!)
      }
    }
    expect([...missing]).toEqual([])
  })
})
