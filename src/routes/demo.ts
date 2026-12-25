import { Router, type Request, type Response } from 'express'
import { logger } from '../helpers/index.ts'
import { crisisRequests, gatePasses, pings, swaps } from '../schema.ts'
import { db } from '../services/db/drizzle.ts'
import { resetUnitTrustScores, swapStore } from '../services/swapStateMachine.ts'
import { pingStore } from './pings.ts'
import { gatePassStore } from './rgp.ts'

export const demoRouter = Router()

/**
 * POST /api/demo/reset — 1-click demo reset endpoint.
 * Wipes active pings, swaps, gate passes, and crisis requests in memory & DB
 * so the 3-minute live demo can be re-run cleanly in under 2 seconds.
 */
demoRouter.post('/reset', async (req: Request, res: Response) => {
  const expectedSecret = process.env.DEMO_RESET_SECRET
  if (expectedSecret && req.headers['x-demo-reset-secret'] !== expectedSecret) {
    res.status(401).json({ error: 'Unauthorized demo reset request' })
    return
  }

  const clearedPings = pingStore.size
  const clearedSwaps = swapStore.size
  const clearedGatePasses = gatePassStore.size

  pingStore.clear()
  swapStore.clear()
  gatePassStore.clear()
  const restoredUnits = await resetUnitTrustScores()

  if (process.env.DATABASE_URL) {
    try {
      await db.delete(gatePasses)
      await db.delete(swaps)
      await db.delete(pings)
      await db.delete(crisisRequests)
    } catch (err) {
      logger.warn({ err }, 'Failed to clear demo tables in DB')
    }
  }

  res.status(200).json({
    reset: true,
    cleared: {
      pings: clearedPings,
      swaps: clearedSwaps,
      gatePasses: clearedGatePasses,
    },
    restoredTrustScores: restoredUnits,
    timestamp: new Date().toISOString(),
  })
})
