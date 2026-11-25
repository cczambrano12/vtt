import { hasMessage, t, tKey } from '.'

/**
 * Server and parser messages arrive in English. Translate the ones we know
 * (exact text first, then the error code); anything else is shown as sent.
 */
export function localizeServerMessage(message: string, code?: string): string {
  const exact = `srv.${message}`
  if (hasMessage(exact)) return tKey(exact)
  const byCode = `code.${code ?? ''}`
  if (code && hasMessage(byCode)) {
    // A code-level fallback loses detail (file names): keep the original in English.
    return message && /\w/.test(message) && !/^[a-z_]+$/.test(message)
      ? `${tKey(byCode)} (${message})`
      : tKey(byCode)
  }
  return message
}

const FORMULA: [RegExp, (match: RegExpMatchArray) => string][] = [
  [/^Cannot read “(.*)”\.$/, (x) => t('formula.cannotRead', { text: x[1]! })],
  [/^Type a formula/, () => t('formula.empty')],
  [/^Roll at least one die\.$/, () => t('formula.atLeastOne')],
  [/^Dice need 2 to (\d+) sides\.$/, (x) => t('formula.sides', { max: x[1]! })],
  [/^Cannot keep (\d+) of (\d+) dice\.$/, (x) => t('formula.keep', { n: x[1]!, count: x[2]! })],
  [/^Too many dice groups\.$/, () => t('formula.groups')],
  [/^At most (\d+) dice per roll\.$/, (x) => t('formula.max', { max: x[1]! })],
  [/^Modifier too large\.$/, () => t('formula.modifier')],
]

export function localizeFormulaError(message: string): string {
  for (const [pattern, render] of FORMULA) {
    const match = message.match(pattern)
    if (match) return render(match)
  }
  return message
}

export const conditionLabel = (key: string, fallback = key) => {
  return tKey(`condition.${key}`, fallback)
}

export const themeLabel = (id: string, fallback = id) => {
  return tKey(`theme.${id}`, fallback)
}
