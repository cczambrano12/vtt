import { createReadStream } from 'node:fs'
import path from 'node:path'
import type { RulesDoc, RulesIndex, RulesSearchResult } from '@vtt/shared'
import { getSystem } from '@vtt/shared'
import { and, eq } from 'drizzle-orm'
import type { FastifyPluginAsync, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { memberTokenFromHeader, verifyMemberToken } from '../auth/member'
import { resolveGm } from '../auth/session'
import { db } from '../db/client'
import { campaigns, sessions } from '../db/schema'
import { renderDoc } from '../rules/markdown'
import { searchVault } from '../rules/search'
import { getVault, IMAGE_TYPES, type Vault, type VaultDoc } from '../rules/vault'
import { AppError } from './errors'

/**
 * Rules reference for a campaign's system. The GM reads everything; a player
 * with a seat in the campaign's live session reads all but the GM-only folders,
 * which answer 404 as if they did not exist.
 */

type Reader = { isGm: boolean; systemId: string }

function readerFor(request: FastifyRequest, campaignId: string): Reader {
  const campaign = db
    .select({ systemId: campaigns.systemId })
    .from(campaigns)
    .where(eq(campaigns.id, campaignId))
    .get()

  if (resolveGm(request)) {
    if (!campaign) throw new AppError(404, 'not_found', 'Campaign not found.')
    return { isGm: true, systemId: campaign.systemId }
  }

  const token = verifyMemberToken(memberTokenFromHeader(request.headers['x-member-token']) ?? '')
  if (!token) throw new AppError(401, 'unauthorized', 'Join the table to read the rules.')
  const live = db
    .select({ campaignId: sessions.campaignId })
    .from(sessions)
    .where(and(eq(sessions.id, token.sessionId), eq(sessions.status, 'live')))
    .get()
  if (!campaign || live?.campaignId !== campaignId) {
    throw new AppError(403, 'forbidden', 'You have no seat in this campaign.')
  }
  return { isGm: false, systemId: campaign.systemId }
}

function vaultFor(reader: Reader): Vault {
  const vault = getVault(reader.systemId)
  if (!vault) throw new AppError(404, 'rules_missing', 'No rules are installed for this system.')
  return vault
}

const canSee = (reader: Reader) => (doc: VaultDoc) => reader.isGm || !doc.gmOnly

const summary = ({ path, title, folders, aliases, gmOnly }: VaultDoc) => ({
  path,
  title,
  folders,
  aliases,
  gmOnly,
})

const Params = z.object({ id: z.string().min(1).max(64) })
const DocQuery = z.object({ path: z.string().min(1).max(500) })
const SearchQuery = z.object({ q: z.string().max(200).default('') })

export const rulesRoutes: FastifyPluginAsync = async (app) => {
  app.get('/campaigns/:id/rules', async (request): Promise<RulesIndex> => {
    const { id } = Params.parse(request.params)
    const reader = readerFor(request, id)
    const systemName = getSystem(reader.systemId).name
    const vault = getVault(reader.systemId)
    if (!vault) return { available: false, systemName, docs: [] }
    const visible = canSee(reader)
    return {
      available: true,
      systemName,
      docs: [...vault.docs.values()].filter(visible).map(summary),
    }
  })

  app.get('/campaigns/:id/rules/doc', async (request): Promise<RulesDoc> => {
    const { id } = Params.parse(request.params)
    const { path: docPath } = DocQuery.parse(request.query)
    const reader = readerFor(request, id)
    const vault = vaultFor(reader)
    const doc = vault.docs.get(docPath)
    if (!doc || !canSee(reader)(doc)) {
      throw new AppError(404, 'not_found', 'No such rules document.')
    }

    const key = `${reader.isGm ? 'gm' : 'player'}:${doc.path}`
    let rendered = vault.renderCache.get(key) as ReturnType<typeof renderDoc> | undefined
    if (!rendered) {
      rendered = renderDoc(vault, doc, reader.isGm)
      vault.renderCache.set(key, rendered)
    }
    return { ...summary(doc), ...rendered }
  })

  app.get('/campaigns/:id/rules/search', async (request): Promise<RulesSearchResult> => {
    const { id } = Params.parse(request.params)
    const { q } = SearchQuery.parse(request.query)
    const reader = readerFor(request, id)
    const vault = vaultFor(reader)
    return { query: q, hits: searchVault(vault, q, canSee(reader)) }
  })

  app.get('/campaigns/:id/rules/image', async (request, reply) => {
    const { id } = Params.parse(request.params)
    const { path: imagePath } = DocQuery.parse(request.query)
    const reader = readerFor(request, id)
    const vault = vaultFor(reader)
    // Looked up in the index, never joined onto the file system.
    const image = vault.imagesByPath.get(imagePath)
    if (!image || (image.gmOnly && !reader.isGm)) {
      throw new AppError(404, 'not_found', 'No such image.')
    }
    return reply
      .header('content-type', IMAGE_TYPES[path.extname(image.file).toLowerCase()]!)
      .header('x-content-type-options', 'nosniff')
      .header('cache-control', 'private, max-age=3600')
      .send(createReadStream(image.file))
  })
}
