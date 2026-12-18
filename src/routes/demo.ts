import { Router, type Request, type Response } from 'express'
import { swapStore } from '../services/swapStateMachine.ts'
import { pingStore } from './pings.ts'
import { gatePassStore } from './rgp.ts'

export const demoRouter = Router()

/**
 * POST /api/demo/reset — 1-click demo reset endpoint.
 * Wipes active pings, swaps, and gate passes so the 3-minute live demo
 * can be re-run cleanly in under 2 seconds.
 */
demoRouter.post('/reset', (req: Request, res: Response) => {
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

  res.status(200).json({
    reset: true,
    cleared: {
      pings: clearedPings,
      swaps: clearedSwaps,
      gatePasses: clearedGatePasses,
    },
    timestamp: new Date().toISOString(),
  })
})
