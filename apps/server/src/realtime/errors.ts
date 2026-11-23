import type { ServerErrorCode } from '@vtt/shared'

/** An intent was rejected. The socket stays connected; only the intent fails. */
export class IntentError extends Error {
  constructor(
    readonly code: ServerErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'IntentError'
  }
}
