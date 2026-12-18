import { eq } from 'drizzle-orm'
import { Router, type Request, type Response } from 'express'
import { IndustrialZone, type IndustrialZoneValue } from '../../contract/types.ts'
import { clusterPools, units } from '../schema.ts'
import { db } from '../services/db/drizzle.ts'
import { SEED_CLUSTER_POOLS, SEED_UNITS } from '../services/db/seedData.ts'

export const clusterRouter = Router()

/** GET /api/cluster/immunity — Cluster Immunity pools & Trust Score leaderboard */
clusterRouter.get('/immunity', async (req: Request, res: Response) => {
  const zone: IndustrialZoneValue =
    typeof req.query.zone === 'string' && req.query.zone in IndustrialZone
      ? (req.query.zone as IndustrialZoneValue)
      : IndustrialZone.HINGNA_MIDC

  const pools = process.env.DATABASE_URL
    ? await db.select().from(clusterPools).where(eq(clusterPools.zone, zone))
    : SEED_CLUSTER_POOLS.filter((p) => p.zone === zone)

  const allUnits = process.env.DATABASE_URL ? await db.select().from(units) : SEED_UNITS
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
    leaderboard,
  })
})
