import { and, eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { RealtimeEvents } from '../../contract/events.ts'
import { SwapStatus, type EscrowBreakdown } from '../../contract/types.ts'
import { crisisRequests, ghostInventory, pings, units } from '../schema.ts'
import { logger } from '../helpers/index.ts'
import { db } from '../services/db/drizzle.ts'
import { SEED_GHOST_INVENTORY, SEED_UNITS } from '../services/db/seedData.ts'
import { sendBookingEmailToOwner } from '../services/email.ts'
import { publishToUnit } from '../services/realtime.ts'
import {
  BRIDGE_COVER_CAP_INR,
  calculateBridgeInsuranceFee,
  createSwapRecord,
  updateSwapRecord,
} from '../services/swapStateMachine.ts'

const createOrderSchema = z.object({
  buyerUnitId: z.string().min(1),
  sellerUnitId: z.string().min(1),
  sku: z.string().min(1),
  productName: z.string().optional(),
  partMrpInr: z.number().positive(),
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1),
  deliveryEta: z.string().optional(),
  sellerEmail: z.string().email().optional(),
  listingId: z.string().optional(),
  partCondition: z.enum(['NEW_WITH_PAPERS', 'USED_NO_PAPERS']).optional(),
  provenanceNote: z.string().nullable().optional(),
  machineRiskExposureInr: z.number().nonnegative().optional(),
})

async function findUnit(unitId: string) {
  if (process.env.DATABASE_URL) {
    const rows = await db.select().from(units).where(eq(units.id, unitId)).limit(1)
    if (rows[0]) return rows[0]
  }
  return SEED_UNITS.find((u) => u.id === unitId)
}

async function findListing(params: { listingId?: string; sellerUnitId: string; sku: string }) {
  if (process.env.DATABASE_URL) {
    if (params.listingId) {
      const rows = await db
        .select()
        .from(ghostInventory)
        .where(eq(ghostInventory.id, params.listingId))
        .limit(1)
      if (rows[0]) return rows[0]
    }
    const rows = await db
      .select()
      .from(ghostInventory)
      .where(
        and(eq(ghostInventory.unitId, params.sellerUnitId), eq(ghostInventory.sku, params.sku))
      )
      .limit(1)
    if (rows[0]) return rows[0]
  }
  return (
    SEED_GHOST_INVENTORY.find((i) => params.listingId && i.id === params.listingId) ??
    SEED_GHOST_INVENTORY.find(
      (i) => i.unitId === params.sellerUnitId && i.sku === params.sku
    ) ??
    null
  )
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

  const listing = await findListing({
    listingId: parsed.data.listingId,
    sellerUnitId: parsed.data.sellerUnitId,
    sku: parsed.data.sku,
  })
  const partCondition = parsed.data.partCondition ?? listing?.partCondition ?? 'NEW_WITH_PAPERS'
  const provenanceNote =
    parsed.data.provenanceNote !== undefined
      ? parsed.data.provenanceNote
      : (listing?.provenanceNote ?? null)

  const crisisId = `crs_order_${randomUUID().slice(0, 8)}`
  const pingId = `png_direct_${randomUUID().slice(0, 8)}`

  if (process.env.DATABASE_URL) {
    try {
      await db
        .insert(crisisRequests)
        .values({
          id: crisisId,
          requestingUnitId: parsed.data.buyerUnitId,
          requestedSku: parsed.data.sku,
          partDescription: parsed.data.productName ?? listing?.partName ?? parsed.data.sku,
          category: listing?.category ?? 'OTHER',
          hourlyDowntimeCostInr: 25000,
          oemLeadTimeHours: 72,
          status: 'RESOLVED',
        })
        .onConflictDoNothing({ target: crisisRequests.id })
      await db
        .insert(pings)
        .values({
          id: pingId,
          crisisId,
          targetUnitId: parsed.data.sellerUnitId,
          sku: parsed.data.sku,
          tier: parsed.data.tier,
          bountyInr: Math.max(150, Math.round(parsed.data.partMrpInr * 0.15)),
          status: 'CONFIRMED',
          partCondition,
          provenanceNote,
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          respondedAt: new Date(),
        })
        .onConflictDoNothing({ target: pings.id })
    } catch (err) {
      logger.error({ err, crisisId, pingId }, 'Failed to insert parent crisis/ping for direct order')
    }
  }

  let swap = createSwapRecord({
    crisisId,
    pingId,
    borrowerUnitId: parsed.data.buyerUnitId,
    lenderUnitId: parsed.data.sellerUnitId,
    sku: parsed.data.sku,
    tier: parsed.data.tier,
    partMrpInr: parsed.data.partMrpInr,
    partCondition,
    provenanceNote,
    machineRiskExposureInr: parsed.data.machineRiskExposureInr,
  })

  if (partCondition === 'USED_NO_PAPERS') {
    const bridgeInsuranceFeeInr = calculateBridgeInsuranceFee(swap.partMrpInr)
    const bridgeCoverCapInr = BRIDGE_COVER_CAP_INR
    const totalInr = swap.partMrpInr + swap.urgencyBountyInr + bridgeInsuranceFeeInr
    const escrowBreakdown: EscrowBreakdown = {
      partMrpInr: swap.partMrpInr,
      urgencyBountyInr: swap.urgencyBountyInr,
      bridgeInsuranceOptIn: true,
      bridgeInsuranceFeeInr,
      bridgeCoverCapInr,
      totalInr,
    }
    swap = updateSwapRecord(swap.id, {
      inspectionStatus: 'PENDING_QUARANTINE',
      inspectionResult: null,
      burnInStatus: 'NONE',
      burnInEndsAt: null,
      bridgeInsuranceOptIn: true,
      bridgeInsuranceFeeInr,
      bridgeCoverCapInr,
      misrepresentationPenaltyInr: 0,
      damageClaim: null,
      totalEscrowInr: totalInr,
      escrowBreakdown,
    })
  }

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
