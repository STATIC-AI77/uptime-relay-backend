import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { RealtimeEvents } from '../../contract/events.ts'
import type { Ping } from '../../contract/types.ts'
import { pings as pingsTable } from '../schema.ts'
import { crisisStore } from '../services/crisisSearch.ts'
import { db } from '../services/db/drizzle.ts'
import { SEED_UNITS } from '../services/db/seedData.ts'
import { rankPingTargets } from '../services/pingScoring.ts'
import { publishToCrisis, publishToUnit } from '../services/realtime.ts'

export const pingStore = new Map<string, Ping>()

const broadcastPingBodySchema = z.object({
  targetUnitIds: z.array(z.string().min(1)).min(1),
  sku: z.string().min(1),
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  bountyInr: z.number().nonnegative(),
  requestingUnitName: z.string().optional(),
  partName: z.string().optional(),
})

const respondPingBodySchema = z.object({
  unitId: z.string().min(1),
  status: z.enum(['YES_IN_STOCK', 'UNAVAILABLE']),
  quantity: z.number().int().positive().optional(),
  bountyAccepted: z.boolean().optional(),
  partCondition: z.enum(['NEW_WITH_PAPERS', 'USED_NO_PAPERS']).optional(),
  provenanceNote: z.string().nullable().optional(),
  verificationPhotoUrl: z.string().optional(),
})

export const pingsRouter = Router()

/** GET /api/crisis/:id/ping-candidates — Preview smart-ranked ping targets */
pingsRouter.get('/crisis/:id/ping-candidates', async (req: Request, res: Response) => {
  const crisisId = String(req.params.id)
  const crisis = crisisStore.get(crisisId)
  const rawIds =
    typeof req.query.unitIds === 'string' ? req.query.unitIds.split(',').filter(Boolean) : []
  const targetUnitIds = rawIds.length > 0 ? rawIds : SEED_UNITS.map((u) => u.id)

  const rankedTargets = await rankPingTargets({
    targetUnitIds,
    requestingUnitId: crisis?.requestingUnitId,
    recentPings: Array.from(pingStore.values()),
  })

  res.status(200).json({ crisisId, rankedTargets })
})

/** POST /api/crisis/:id/ping — 60-second Silent Radar Ping broadcaster (Smart Ping Routing) */
pingsRouter.post('/crisis/:id/ping', async (req: Request, res: Response) => {
  const crisisId = String(req.params.id)
  const parsed = broadcastPingBodySchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid ping broadcast payload', details: parsed.error.issues })
    return
  }

  const crisis = crisisStore.get(crisisId)
  const rankedTargets = await rankPingTargets({
    targetUnitIds: parsed.data.targetUnitIds,
    requestingUnitId: crisis?.requestingUnitId,
    recentPings: Array.from(pingStore.values()),
  })
  const orderedUnitIds = rankedTargets.map((r) => r.unitId)

  const now = new Date()
  const expiresAt = new Date(now.getTime() + 60_000)
  const pings: Ping[] = []

  for (const targetUnitId of orderedUnitIds) {
    const ping: Ping = {
      id: `png_${randomUUID().slice(0, 8)}`,
      crisisId,
      targetUnitId,
      sku: parsed.data.sku,
      tier: parsed.data.tier,
      bountyInr: parsed.data.bountyInr,
      status: 'SENT',
      partCondition: 'NEW_WITH_PAPERS',
      provenanceNote: null,
      verificationPhotoUrl: null,
      respondedAt: null,
      expiresAt: expiresAt.toISOString(),
      createdAt: now.toISOString(),
    }
    pingStore.set(ping.id, ping)
    pings.push(ping)

    if (process.env.DATABASE_URL) {
      await db.insert(pingsTable).values({
        ...ping,
        respondedAt: null,
        expiresAt: new Date(ping.expiresAt),
        createdAt: new Date(ping.createdAt),
      })
    }

    await publishToUnit(targetUnitId, {
      event: RealtimeEvents.PING_RECEIVED,
      ping,
      requestingUnitName: parsed.data.requestingUnitName ?? 'Factory A (Hingna MIDC)',
      partName: parsed.data.partName ?? parsed.data.sku,
      bountyInr: parsed.data.bountyInr,
      expiresInSeconds: 60,
    })
  }

  res.status(201).json({
    crisisId,
    pings,
    rankedTargets,
    expiresInSeconds: 60,
  })
})

/** POST /api/pings/:id/respond — Storekeeper Responder endpoint */
pingsRouter.post('/pings/:id/respond', async (req: Request, res: Response) => {
  const pingId = String(req.params.id)
  const parsed = respondPingBodySchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid ping response payload', details: parsed.error.issues })
    return
  }

  const existing = pingStore.get(pingId)
  if (!existing) {
    res.status(404).json({ error: `Ping not found: ${pingId}` })
    return
  }

  const accepted = parsed.data.status === 'YES_IN_STOCK'
  const partCondition = parsed.data.partCondition ?? existing.partCondition ?? 'NEW_WITH_PAPERS'
  const provenanceNote =
    parsed.data.provenanceNote !== undefined
      ? parsed.data.provenanceNote
      : (existing.provenanceNote ?? null)
  const updated: Ping = {
    ...existing,
    status: accepted ? 'CONFIRMED' : 'DECLINED',
    partCondition,
    provenanceNote,
    verificationPhotoUrl: parsed.data.verificationPhotoUrl ?? existing.verificationPhotoUrl,
    respondedAt: new Date().toISOString(),
  }
  pingStore.set(pingId, updated)

  if (process.env.DATABASE_URL) {
    await db
      .update(pingsTable)
      .set({
        status: updated.status,
        partCondition: updated.partCondition ?? 'NEW_WITH_PAPERS',
        provenanceNote: updated.provenanceNote ?? null,
        verificationPhotoUrl: updated.verificationPhotoUrl,
        respondedAt: updated.respondedAt ? new Date(updated.respondedAt) : null,
      })
      .where(eq(pingsTable.id, pingId))
  }

  const responderUnit = SEED_UNITS.find((u) => u.id === parsed.data.unitId)
  await publishToCrisis(updated.crisisId, {
    event: RealtimeEvents.PING_RESPONDED,
    ping: updated,
    responderUnitName: responderUnit?.name ?? parsed.data.unitId,
    accepted,
  })

  res.status(200).json({ ping: updated })
})
