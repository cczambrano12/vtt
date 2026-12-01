import { SceneInput, SceneUpdateInput, newId, recalibrated, type GridSpec } from '@vtt/shared'
import { eq, sql } from 'drizzle-orm'
import type { FastifyPluginAsync } from 'fastify'
import { requireGm } from '../auth/session'
import { db } from '../db/client'
import { toScene } from '../db/mappers'
import { assets, campaigns, scenes } from '../db/schema'
import { floorSvg } from '../mapping/svg'
import { drawnSceneProblem, loadDrawing, resizeStoredCanvas } from '../realtime/drawing'
import { refitStoredFog } from '../realtime/fog'
import { closeRoomsForScene, publishSceneUpdate } from '../realtime/registry'
import { gridScale, rescaleStoredScene } from '../realtime/rescale'
import { AppError } from './errors'

type GridType = GridSpec['type']

export const sceneRoutes: FastifyPluginAsync = async (app) => {
  app.post('/campaigns/:id/scenes', { preHandler: requireGm }, async (request, reply) => {
    const { id: campaignId } = request.params as { id: string }
    const campaign = db.select().from(campaigns).where(eq(campaigns.id, campaignId)).get()
    if (!campaign) throw new AppError(404, 'not_found', 'Campaign not found.')

    const input = SceneInput.parse(request.body)
    const now = Date.now()
    const maxSort =
      db
        .select({ value: sql<number>`coalesce(max(${scenes.sort}), -1)` })
        .from(scenes)
        .where(eq(scenes.campaignId, campaignId))
        .get()?.value ?? -1

    const drawn = input.mapKind === 'drawn'
    const id = newId('scn')
    db.insert(scenes)
      .values({
        id,
        campaignId,
        name: input.name,
        sort: maxSort + 1,
        mapKind: input.mapKind,
        gridType: 'square',
        gridSize: drawn ? input.gridSize : 100,
        offsetX: 0,
        offsetY: 0,
        width: drawn ? input.cols * input.gridSize : 3000,
        height: drawn ? input.rows * input.gridSize : 2000,
        ambientLight: 0,
        createdAt: now,
        updatedAt: now,
      })
      .run()

    const created = db.select().from(scenes).where(eq(scenes.id, id)).get()
    if (!created) throw new AppError(500, 'internal', 'Failed to create the scene.')

    reply.code(201)
    return { scene: toScene(created) }
  })

  app.patch('/scenes/:id', { preHandler: requireGm }, async (request) => {
    const { id } = request.params as { id: string }
    const input = SceneUpdateInput.parse(request.body)
    const scene = db.select().from(scenes).where(eq(scenes.id, id)).get()
    if (!scene) throw new AppError(404, 'not_found', 'Scene not found.')

    if (input.mapAssetId) {
      const asset = db.select().from(assets).where(eq(assets.id, input.mapAssetId)).get()
      if (!asset || asset.campaignId !== scene.campaignId) {
        throw new AppError(400, 'invalid_asset', 'That asset does not belong to this campaign.')
      }
    }

    const before = toScene(scene)
    const problem = drawnSceneProblem(before, { ...before, ...input }, loadDrawing(id).rings)
    if (problem) throw new AppError(400, 'invalid_scene', problem)

    if (Object.keys(input).length > 0) {
      // Revealed cells are grid coordinates; a moved grid starts them over.
      const reset = recalibrated(scene, { ...scene, ...input })
      db.update(scenes)
        .set({ ...input, ...(reset ? { revealedHexes: [] } : {}), updatedAt: Date.now() })
        .where(eq(scenes.id, id))
        .run()
    }

    const updated = db.select().from(scenes).where(eq(scenes.id, id)).get()
    if (!updated) throw new AppError(404, 'not_found', 'Scene not found.')
    // A new cell size keeps tokens and lights the same number of cells.
    const stretched = gridScale(
      {
        type: scene.gridType as GridType,
        size: scene.gridSize,
        width: scene.width,
        height: scene.height,
      },
      {
        type: updated.gridType as GridType,
        size: updated.gridSize,
        width: updated.width,
        height: updated.height,
      },
    )
    const after = toScene(updated)
    // A drawn canvas crops and extends; only a map image stretches.
    const drawn = after.mapKind === 'drawn'
    const scale = drawn ? { ...stretched, x: 1, y: 1 } : stretched
    const live = publishSceneUpdate(after, scale)
    if (!live) {
      rescaleStoredScene(id, scale)
      if (before.width !== after.width || before.height !== after.height) {
        refitStoredFog(after, scale)
        if (drawn) resizeStoredCanvas(after)
      }
    }
    return { scene: after }
  })

  /** The floor of a drawn scene as a picture. The page adds the scene's version to the URL. */
  app.get('/scenes/:id/thumb.svg', { preHandler: requireGm }, async (request, reply) => {
    const { id } = request.params as { id: string }
    const scene = db.select().from(scenes).where(eq(scenes.id, id)).get()
    if (!scene || scene.mapKind !== 'drawn')
      throw new AppError(404, 'not_found', 'Scene not found.')
    reply.header('content-type', 'image/svg+xml; charset=utf-8')
    reply.header('cache-control', 'private, no-cache')
    return floorSvg(loadDrawing(id).rings, scene.width, scene.height)
  })

  app.delete('/scenes/:id', { preHandler: requireGm }, async (request, reply) => {
    const { id } = request.params as { id: string }
    closeRoomsForScene(id, 'The GM deleted this scene.')
    db.delete(scenes).where(eq(scenes.id, id)).run()
    reply.code(204)
  })
}
