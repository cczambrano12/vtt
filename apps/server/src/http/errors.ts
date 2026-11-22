import type { FastifyInstance, FastifyReply } from 'fastify'
import { ZodError } from 'zod'

export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message)
    this.name = 'AppError'
  }
}

function send(
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
  details?: unknown,
) {
  return reply.code(status).send({ code, message, ...(details === undefined ? {} : { details }) })
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error: unknown, request, reply) => {
    if (error instanceof AppError) {
      return send(reply, error.statusCode, error.code, error.message, error.details)
    }

    if (error instanceof ZodError) {
      return send(reply, 400, 'invalid', 'Invalid request.', error.issues)
    }

    const known = error as { statusCode?: number; code?: string; message?: string }

    if (known.code === 'FST_REQ_FILE_TOO_LARGE' || known.statusCode === 413) {
      return send(reply, 413, 'file_too_large', 'The file exceeds the 50 MB limit.')
    }

    if (
      known.code?.startsWith('FST_') &&
      typeof known.statusCode === 'number' &&
      known.statusCode >= 400 &&
      known.statusCode < 500
    ) {
      return send(reply, known.statusCode, 'bad_request', known.message ?? 'Bad request.')
    }

    request.log.error({ err: error }, 'unhandled request error')
    return send(reply, 500, 'internal', 'Internal server error.')
  })
}
