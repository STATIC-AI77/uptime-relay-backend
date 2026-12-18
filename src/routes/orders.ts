import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { RealtimeEvents } from '../../contract/events.ts'
import { SwapStatus } from '../../contract/types.ts'
import { units } from '../schema.ts'
import { db } from '../services/db/drizzle.ts'
import { SEED_UNITS } from '../services/db/seedData.ts'
import { sendBookingEmailToOwner } from '../services/email.ts'
import { publishToUnit } from '../services/realtime.ts'
import { createSwapRecord } from '../services/swapStateMachine.ts'

const createOrderSchema = z.object({
  buyerUnitId: z.string().min(1),
  sellerUnitId: z.string().min(1),
  sku: z.string().min(1),
  productName: z.string().optional(),
  partMrpInr: z.number().positive(),
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1),
  deliveryEta: z.string().optional(),
  sellerEmail: z.string().email().optional(),
})

async function findUnit(unitId: string) {
  if (process.env.DATABASE_URL) {
    const rows = await db.select().from(units).where(eq(units.id, unitId)).limit(1)
    if (rows[0]) return rows[0]
  }
  return SEED_UNITS.find((u) => u.id === unitId)
}

export const ordersRouter = Router()

/**
 * POST /api/orders
 * Books a listed machine part from another org using the Borrow-and-Replace swap protocol
 * and emails the seller org owner via Brevo.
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

  const [buyerUnit, sellerUnit] = await Promise.all([
    findUnit(parsed.data.buyerUnitId),
    findUnit(parsed.data.sellerUnitId),
  ])

  const recipientEmail =
    parsed.data.sellerEmail ??
    (sellerUnit?.contactName.includes('@') ? sellerUnit.contactName : undefined)

  if (recipientEmail) {
    await sendBookingEmailToOwner({
      toEmail: recipientEmail,
      toName: sellerUnit?.name ?? parsed.data.sellerUnitId,
      requesterName: buyerUnit?.name ?? parsed.data.buyerUnitId,
      productName: parsed.data.productName ?? parsed.data.sku,
      sku: parsed.data.sku,
      partMrpInr: swap.partMrpInr,
      urgencyBountyInr: swap.urgencyBountyInr,
      totalEscrowInr: swap.totalEscrowInr,
      bookedAt: swap.createdAt,
      deliveryEta: parsed.data.deliveryEta ?? 'Within 60 mins',
    })
  }

  res.status(201).json({ swap })
})
