import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { IndustrialZone, type ClusterPool, type IndustrialZoneValue } from '../../contract/types.ts'
import { logger } from '../helpers/index.ts'
import { clusterPools, units } from '../schema.ts'
import {
  customClusterPoolsStore,
  generateClusterPoolRecommendations,
} from '../services/clusterForecast.ts'
import { db } from '../services/db/drizzle.ts'
import { SEED_CLUSTER_POOLS, SEED_UNITS } from '../services/db/seedData.ts'

const createClusterPoolSchema = z.object({
  zone: z.enum(['HINGNA_MIDC', 'BUTIBORI_MIDC', 'MIHAN']),
  sku: z.string().min(1),
  partName: z.string().min(1),
  category: z.enum([
    'BEARING',
    'V_BELT',
    'PROXIMITY_SENSOR',
    'SOLENOID_VALVE',
    'VFD_DRIVE',
    'HYDRAULIC_VALVE',
    'OTHER',
  ]),
  affectedUnitsCount: z.number().int().positive(),
  breakdownsLast90Days: z.number().int().nonnegative(),
  unitCostInr: z.number().int().positive(),
  perUnitContributionInr: z.number().int().positive(),
  anchorDealerUnitId: z.string().min(1),
  anchorDealerName: z.string().min(1),
  estimatedDispatchMinutes: z.number().int().positive().optional(),
})

export const clusterRouter = Router()

function parseZone(raw: unknown): IndustrialZoneValue {
  return typeof raw === 'string' && raw in IndustrialZone
    ? (raw as IndustrialZoneValue)
    : IndustrialZone.HINGNA_MIDC
}

/** GET /api/cluster/immunity — Cluster Immunity pools, AI recommendations & Trust Score leaderboard */
clusterRouter.get('/immunity', async (req: Request, res: Response) => {
  const zone = parseZone(req.query.zone)

  const pools = process.env.DATABASE_URL
    ? await db.select().from(clusterPools).where(eq(clusterPools.zone, zone))
    : [
        ...SEED_CLUSTER_POOLS.filter((p) => p.zone === zone),
        ...customClusterPoolsStore.filter((p) => p.zone === zone),
      ]

  const allUnits = process.env.DATABASE_URL ? await db.select().from(units) : SEED_UNITS
  const recommendations = await generateClusterPoolRecommendations({
    zone,
    existingPools: pools,
    allUnits,
  })

  const leaderboard = [...allUnits]
    .sort((a, b) => b.trustScore - a.trustScore)
    .slice(0, 10)
    .map((u) => ({
      unitId: u.id,
      unitName: u.name,
      type: u.type,
      trustScore: u.trustScore,
      swapsCompleted: u.swapsCompleted,
    }))

  res.status(200).json({
    zone,
    pools,
    recommendations,
    leaderboard,
  })
})

/** GET /api/cluster/recommendations — Predictive safety-stock pool recommendations */
clusterRouter.get('/recommendations', async (req: Request, res: Response) => {
  const zone = parseZone(req.query.zone)
  const pools = process.env.DATABASE_URL
    ? await db.select().from(clusterPools).where(eq(clusterPools.zone, zone))
    : [
        ...SEED_CLUSTER_POOLS.filter((p) => p.zone === zone),
        ...customClusterPoolsStore.filter((p) => p.zone === zone),
      ]
  const allUnits = process.env.DATABASE_URL ? await db.select().from(units) : SEED_UNITS
  const recommendations = await generateClusterPoolRecommendations({
    zone,
    existingPools: pools,
    allUnits,
  })
  res.status(200).json({ zone, recommendations })
})

/** POST /api/cluster/pools — Create a co-owned safety-stock pool from a recommendation */
clusterRouter.post('/pools', async (req: Request, res: Response) => {
  const parsed = createClusterPoolSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid cluster pool payload', details: parsed.error.issues })
    return
  }

  const pool: ClusterPool = {
    id: `pool_${randomUUID().slice(0, 8)}`,
    ...parsed.data,
    estimatedDispatchMinutes: parsed.data.estimatedDispatchMinutes ?? 20,
    isActive: true,
  }
  customClusterPoolsStore.push(pool)

  if (process.env.DATABASE_URL) {
    try {
      await db.insert(clusterPools).values(pool)
    } catch (err) {
      logger.warn({ err }, 'Failed to persist cluster pool to DB')
    }
  }

  res.status(201).json({ pool })
})
