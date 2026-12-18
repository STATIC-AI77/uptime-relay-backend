import { randomUUID } from 'node:crypto'
import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { RealtimeEvents } from '../../contract/events.ts'
import { SwapStatus } from '../../contract/types.ts'
import { publishToUnit } from '../services/realtime.ts'
import { createSwapRecord } from '../services/swapStateMachine.ts'

const createOrderSchema = z.object({
  buyerUnitId: z.string().min(1),
  sellerUnitId: z.string().min(1),
  sku: z.string().min(1),
  partMrpInr: z.number().positive(),
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1),
})

export const ordersRouter = Router()

/**
 * POST /api/orders
 * Books a listed machine part from another org using the Borrow-and-Replace swap protocol.
 */
ordersRouter.post('/', async (req: Request, res: Response) => {
  const parsed = createOrderSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid order payload', details: parsed.error.issues })
    return
  }

  const swap = createSwapRecord({
    crisisId: `crs_order_${randomUUID().slice(0, 8)}`,
    pingId: `png_direct_${randomUUID().slice(0, 8)}`,
    borrowerUnitId: parsed.data.buyerUnitId,
    lenderUnitId: parsed.data.sellerUnitId,
    sku: parsed.data.sku,
    tier: parsed.data.tier,
    partMrpInr: parsed.data.partMrpInr,
  })

  await publishToUnit(swap.lenderUnitId, {
    event: RealtimeEvents.SWAP_STATUS_CHANGED,
    swap,
    previousStatus: SwapStatus.OPEN,
    newStatus: swap.status,
  })

  res.status(201).json({ swap })
})
