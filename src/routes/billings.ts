import { desc, eq } from 'drizzle-orm'
import { Router, type Request, type Response } from 'express'
import type { EscrowBreakdown, Swap } from '../../contract/types.ts'
import { crisisRequests, swaps as swapsTable, units as unitsTable } from '../schema.ts'
import { crisisStore } from '../services/crisisSearch.ts'
import { db } from '../services/db/drizzle.ts'
import { SEED_UNITS } from '../services/db/seedData.ts'
import { swapStore } from '../services/swapStateMachine.ts'

function serializeSwapForBilling(swap: Swap) {
  const escrowBreakdown: EscrowBreakdown = swap.escrowBreakdown ?? {
    partMrpInr: swap.partMrpInr,
    urgencyBountyInr: swap.urgencyBountyInr,
    bridgeInsuranceOptIn: swap.bridgeInsuranceOptIn ?? false,
    bridgeInsuranceFeeInr: swap.bridgeInsuranceFeeInr ?? 0,
    bridgeCoverCapInr: swap.bridgeCoverCapInr ?? 0,
    totalInr: swap.totalEscrowInr,
  }
  return {
    ...swap,
    partCondition: swap.partCondition ?? 'NEW_WITH_PAPERS',
    provenanceNote: swap.provenanceNote ?? null,
    machineRiskExposureInr: swap.machineRiskExposureInr ?? 2500000,
    inspectionStatus: swap.inspectionStatus ?? 'NOT_REQUIRED',
    inspectionResult: swap.inspectionResult ?? null,
    burnInStatus: swap.burnInStatus ?? 'NONE',
    burnInEndsAt: swap.burnInEndsAt ?? null,
    bridgeInsuranceOptIn: swap.bridgeInsuranceOptIn ?? false,
    bridgeInsuranceFeeInr: swap.bridgeInsuranceFeeInr ?? 0,
    bridgeCoverCapInr: swap.bridgeCoverCapInr ?? 0,
    misrepresentationPenaltyInr: swap.misrepresentationPenaltyInr ?? 0,
    damageClaim: swap.damageClaim ?? null,
    escrowBreakdown,
  }
}

function rowToSwap(row: typeof swapsTable.$inferSelect): Swap {
  return {
    id: row.id,
    crisisId: row.crisisId,
    pingId: row.pingId,
    borrowerUnitId: row.borrowerUnitId,
    lenderUnitId: row.lenderUnitId,
    sku: row.sku,
    tier: row.tier as 1 | 2 | 3,
    partMrpInr: row.partMrpInr,
    urgencyBountyInr: row.urgencyBountyInr,
    totalEscrowInr: row.totalEscrowInr,
    status: row.status,
    partCondition: row.partCondition,
    provenanceNote: row.provenanceNote,
    machineRiskExposureInr: row.machineRiskExposureInr,
    highMachineRiskWarning: row.highMachineRiskWarning,
    inspectionStatus: row.inspectionStatus,
    inspectionResult: row.inspectionResult,
    burnInStatus: row.burnInStatus,
    burnInEndsAt: row.burnInEndsAt ? row.burnInEndsAt.toISOString() : null,
    paymentStatus: row.paymentStatus,
    razorpayPaymentId: row.razorpayPaymentId,
    razorpayRefundId: row.razorpayRefundId,
    revertMode: row.revertMode,
    bridgeInsuranceOptIn: row.bridgeInsuranceOptIn,
    bridgeInsuranceFeeInr: row.bridgeInsuranceFeeInr,
    bridgeCoverCapInr: row.bridgeCoverCapInr,
    escrowBreakdown: row.escrowBreakdown,
    misrepresentationPenaltyInr: row.misrepresentationPenaltyInr,
    damageClaim: row.damageClaim,
    deliveryOtp: row.deliveryOtp,
    deliveredAt: row.deliveredAt ? row.deliveredAt.toISOString() : null,
    restockPoNumber: row.restockPoNumber,
    restockEtaHours: row.restockEtaHours,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export const billingsRouter = Router()

/** GET /api/billings — List all swaps/billings with full Twist S5 fields */
billingsRouter.get('/billings', async (req: Request, res: Response) => {
  const unitId = typeof req.query.unitId === 'string' ? req.query.unitId : undefined

  const allSwaps: Swap[] = process.env.DATABASE_URL
    ? (await db.select().from(swapsTable).orderBy(desc(swapsTable.createdAt))).map(rowToSwap)
    : Array.from(swapStore.values())

  const filtered = unitId
    ? allSwaps.filter((s) => s.borrowerUnitId === unitId || s.lenderUnitId === unitId)
    : allSwaps

  const billings = filtered.map(serializeSwapForBilling)
  res.status(200).json({ count: billings.length, billings, items: billings })
})

/** GET /api/billings/:id — Fetch a single billing/swap with full Twist S5 fields */
billingsRouter.get('/billings/:id', async (req: Request, res: Response) => {
  const id = String(req.params.id)

  let found: Swap | null = swapStore.get(id) ?? null
  if (!found && process.env.DATABASE_URL) {
    const rows = await db.select().from(swapsTable).where(eq(swapsTable.id, id)).limit(1)
    if (rows[0]) {
      found = rowToSwap(rows[0])
    }
  }

  if (!found) {
    res.status(404).json({ error: `Billing record not found: ${id}` })
    return
  }

  const billing = serializeSwapForBilling(found)
  res.status(200).json({ billing, swap: billing })
})

/** GET /api/crises — List crises and units (with email/phone/contactPhone) */
billingsRouter.get('/crises', async (_req: Request, res: Response) => {
  const crises = process.env.DATABASE_URL
    ? (await db.select().from(crisisRequests).orderBy(desc(crisisRequests.createdAt))).map((c) => ({
        ...c,
        createdAt: c.createdAt.toISOString(),
        resolvedAt: c.resolvedAt ? c.resolvedAt.toISOString() : null,
      }))
    : Array.from(crisisStore.values())

  const unitsList = process.env.DATABASE_URL
    ? (await db.select().from(unitsTable).orderBy(desc(unitsTable.createdAt))).map((u) => ({
        ...u,
        email: u.contactName.includes('@') ? u.contactName : null,
        phone: u.contactPhone,
        createdAt: u.createdAt.toISOString(),
      }))
    : SEED_UNITS.map((u) => ({
        ...u,
        email: u.email ?? (u.contactName.includes('@') ? u.contactName : null),
        phone: u.phone ?? u.contactPhone,
      }))

  res.status(200).json({ crises, units: unitsList })
})
