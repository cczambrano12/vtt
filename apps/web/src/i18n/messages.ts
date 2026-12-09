import { campaign } from './campaign'
import { common } from './common'
import { errorCodes, serverErrors } from './errors'
import { home } from './home'
import { rules } from './rules'
import { sidebar } from './sidebar'
import { table } from './table'

const prefixed = <T extends Record<string, unknown>>(entries: T) =>
  Object.fromEntries(Object.entries(entries).map(([key, value]) => [`srv.${key}`, value])) as {
    [K in keyof T as `srv.${K & string}`]: T[K]
  }

export const messages = {
  ...common,
  ...home,
  ...campaign,
  ...table,
  ...sidebar,
  ...rules,
  ...errorCodes,
  ...prefixed(serverErrors),
}
