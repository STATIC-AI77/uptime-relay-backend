import { Router, type Request, type Response } from 'express'
import { IndustrialZone } from '../../contract/types.ts'
import { SEED_CLUSTER_POOLS, SEED_UNITS } from '../services/db/seedData.ts'

export const clusterRouter = Router()

/** GET /api/cluster/immunity — Cluster Immunity pools & Trust Score leaderboard */
clusterRouter.get('/immunity', (req: Request, res: Response) => {
  const zone =
    typeof req.query.zone === 'string' && req.query.zone in IndustrialZone
      ? req.query.zone
      : IndustrialZone.HINGNA_MIDC

  const pools = SEED_CLUSTER_POOLS.filter((p) => p.zone === zone)
  const leaderboard = [...SEED_UNITS]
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
