import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type {
  PartCondition,
  PaymentStatus,
  RevertMode,
  Swap,
  SwapStatusValue,
} from '../../contract/types.ts'
import { SwapStatus } from '../../contract/types.ts'
import { logger } from '../helpers/index.ts'
import { swaps as swapsTable, units as unitsTable } from '../schema.ts'
import { db } from './db/drizzle.ts'
import { SEED_UNITS } from './db/seedData.ts'

const INITIAL_TRUST_SCORES = new Map<string, number>(SEED_UNITS.map((u) => [u.id, u.trustScore]))

const ALLOWED_TRANSITIONS: Record<SwapStatusValue, SwapStatusValue[]> = {
  OPEN: ['PINGING', 'CANCELLED'],
  PINGING: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['ESCROW_LOCKED', 'REJECTED_UNSAFE', 'CANCELLED'],
  ESCROW_LOCKED: ['RGP_ISSUED', 'BRIDGE_ACTIVE', 'REJECTED_UNSAFE', 'CANCELLED'],
  RGP_ISSUED: ['BRIDGE_ACTIVE', 'REJECTED_UNSAFE', 'RESTOCK_ORDERED', 'COMPLETED'],
  BRIDGE_ACTIVE: ['RESTOCK_ORDERED', 'DISPUTED_FAILED', 'COMPLETED'],
  RESTOCK_ORDERED: ['COMPLETED', 'DISPUTED_FAILED'],
  REJECTED_UNSAFE: [],
  DISPUTED_FAILED: [],
  COMPLETED: [],
  CANCELLED: [],
}

export function canTransitionSwap(from: SwapStatusValue, to: SwapStatusValue): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false
}

export function assertValidSwapTransition(from: SwapStatusValue, to: SwapStatusValue): void {
  if (!canTransitionSwap(from, to)) {
    throw new Error(`Invalid swap state transition: ${from} -> ${to}`)
  }
}

export function calculateUrgencyBounty(partMrpInr: number): number {
  return Math.max(150, Math.round(partMrpInr * 0.15))
}

export function generateRestockPoNumber(): string {
  const suffix = Math.floor(1000 + Math.random() * 9000)
  return `PO-MIDC-2026-${suffix}`
}

export function generateDeliveryOtp(): string {
  return String(Math.floor(100000 + Math.random() * 900000))
}

export async function adjustUnitTrustScore(unitId: string, delta: number): Promise<number> {
  const seedUnit = SEED_UNITS.find((u) => u.id === unitId)
  const current = seedUnit?.trustScore ?? 80
  const next = Math.max(0, Math.min(100, current + delta))
  if (seedUnit) {
    seedUnit.trustScore = next
  }
  if (process.env.DATABASE_URL) {
    try {
      await db.update(unitsTable).set({ trustScore: next }).where(eq(unitsTable.id, unitId))
    } catch (err) {
      logger.warn({ err, unitId, next }, 'Failed to persist unit trust score adjustment')
    }
  }
  return next
}

export const DEFAULT_BOUNTY_WALLET_INR = 5000
export const BRIDGE_COVER_CAP_INR = 300000

export function calculateBridgeInsuranceFee(partMrpInr: number): number {
  return Math.min(500, Math.max(250, Math.round(partMrpInr * 0.05)))
}

export function calculateMisrepresentationPenalty(partMrpInr: number): number {
  return Math.round(partMrpInr * 2 + 500)
}

export async function suspendUnitUsedListings(unitId: string): Promise<void> {
  const seedUnit = SEED_UNITS.find((u) => u.id === unitId)
  if (seedUnit) {
    seedUnit.usedListingSuspended = true
  }
  if (process.env.DATABASE_URL) {
    try {
      await db
        .update(unitsTable)
        .set({ usedListingSuspended: true })
        .where(eq(unitsTable.id, unitId))
    } catch (err) {
      logger.warn({ err, unitId }, 'Failed to persist usedListingSuspended')
    }
  }
}

export async function clawbackBountyWallet(unitId: string, amountInr: number): Promise<number> {
  const seedUnit = SEED_UNITS.find((u) => u.id === unitId)
  const current = seedUnit?.bountyWalletBalanceInr ?? DEFAULT_BOUNTY_WALLET_INR
  const next = Math.max(0, current - Math.max(0, Math.round(amountInr)))
  if (seedUnit) {
    seedUnit.bountyWalletBalanceInr = next
  }
  if (process.env.DATABASE_URL) {
    try {
      await db
        .update(unitsTable)
        .set({ bountyWalletBalanceInr: next })
        .where(eq(unitsTable.id, unitId))
    } catch (err) {
      logger.warn({ err, unitId, next }, 'Failed to persist bountyWalletBalanceInr clawback')
    }
  }
  return next
}

export async function createRazorpayOrder(
  totalInr: number,
  receipt: string
): Promise<{ orderId: string; amountPaise: number; currency: string; simulated: boolean }> {
  const amountPaise = Math.round(totalInr * 100)
  const keyId = process.env.RAZORPAY_KEY_ID
  const keySecret = process.env.RAZORPAY_KEY_SECRET
  if (!keyId || !keySecret) {
    return {
      orderId: `order_sim_${receipt.slice(0, 8)}`,
      amountPaise,
      currency: 'INR',
      simulated: true,
    }
  }

  try {
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64')
    const res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${auth}`,
      },
      body: JSON.stringify({
        amount: amountPaise,
        currency: 'INR',
        receipt,
      }),
    })
    if (!res.ok) {
      logger.warn({ status: res.status }, 'Razorpay order creation failed; falling back to simulated')
      return {
        orderId: `order_sim_${receipt.slice(0, 8)}`,
        amountPaise,
        currency: 'INR',
        simulated: true,
      }
    }
    const data = (await res.json()) as { id?: string; amount?: number; currency?: string }
    return {
      orderId: data.id ?? `order_sim_${receipt.slice(0, 8)}`,
      amountPaise: typeof data.amount === 'number' ? data.amount : amountPaise,
      currency: data.currency ?? 'INR',
      simulated: false,
    }
  } catch (err) {
    logger.warn({ err }, 'Razorpay order request errored; falling back to simulated')
    return {
      orderId: `order_sim_${receipt.slice(0, 8)}`,
      amountPaise,
      currency: 'INR',
      simulated: true,
    }
  }
}

export async function resetUnitTrustScores(): Promise<number> {
  let restored = 0
  for (const unit of SEED_UNITS) {
    const initial = INITIAL_TRUST_SCORES.get(unit.id)
    if (initial !== undefined) {
      unit.trustScore = initial
      unit.usedListingSuspended = false
      unit.bountyWalletBalanceInr = DEFAULT_BOUNTY_WALLET_INR
      restored += 1
      if (process.env.DATABASE_URL) {
        try {
          await db
            .update(unitsTable)
            .set({
              trustScore: initial,
              usedListingSuspended: false,
              bountyWalletBalanceInr: DEFAULT_BOUNTY_WALLET_INR,
            })
            .where(eq(unitsTable.id, unit.id))
        } catch (err) {
          logger.warn({ err, unitId: unit.id }, 'Failed to reset unit trust score in DB')
        }
      }
    }
  }
  return restored
}

export async function captureRazorpayPayment(
  paymentId: string,
  totalInr: number
): Promise<{ ok: boolean; alreadyCaptured?: boolean; error?: string }> {
  const keyId = process.env.RAZORPAY_KEY_ID
  const keySecret = process.env.RAZORPAY_KEY_SECRET
  if (!keyId || !keySecret) {
    logger.warn({ paymentId }, 'Razorpay credentials missing; skipping live capture')
    return { ok: true }
  }

  try {
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64')
    const res = await fetch(`https://api.razorpay.com/v1/payments/${paymentId}/capture`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${auth}`,
      },
      body: JSON.stringify({
        amount: Math.round(totalInr * 100),
        currency: 'INR',
      }),
    })
    if (res.ok) {
      return { ok: true }
    }
    const text = await res.text()
    if (/already\s+been\s+captured|already\s+captured/i.test(text)) {
      return { ok: true, alreadyCaptured: true }
    }
    logger.warn({ paymentId, status: res.status, text }, 'Razorpay capture returned non-2xx')
    return { ok: false, error: `Razorpay capture failed (${res.status}): ${text}` }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Razorpay capture request failed'
    logger.warn({ err, paymentId }, 'Razorpay capture failed')
    return { ok: false, error: message }
  }
}

export interface RevertEscrowResult {
  revertMode: RevertMode
  refundId: string | null
  amountInr: number
}

export async function revertRazorpayEscrow(
  paymentId: string | null | undefined,
  amountInr: number,
  reason: string,
  swapId?: string
): Promise<RevertEscrowResult> {
  const simulatedRefundId = `rfnd_sim_${(swapId ?? randomUUID()).slice(0, 8)}`
  const keyId = process.env.RAZORPAY_KEY_ID
  const keySecret = process.env.RAZORPAY_KEY_SECRET

  if (!keyId || !keySecret || !paymentId) {
    logger.debug(
      { paymentId, swapId, reason },
      'Razorpay revert simulated (missing credentials or paymentId)'
    )
    return { revertMode: 'SIMULATED_VOID', refundId: simulatedRefundId, amountInr }
  }

  const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64')
  try {
    const getRes = await fetch(`https://api.razorpay.com/v1/payments/${paymentId}`, {
      method: 'GET',
      headers: {
        Authorization: `Basic ${auth}`,
      },
    })
    if (!getRes.ok) {
      logger.warn(
        { paymentId, status: getRes.status },
        'Razorpay payment lookup failed; falling back to SIMULATED_VOID'
      )
      return { revertMode: 'SIMULATED_VOID', refundId: simulatedRefundId, amountInr }
    }

    const data = (await getRes.json()) as { status?: string }
    if (data.status === 'captured') {
      const refundRes = await fetch(`https://api.razorpay.com/v1/payments/${paymentId}/refund`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Basic ${auth}`,
        },
        body: JSON.stringify({
          amount: Math.round(amountInr * 100),
          speed: 'optimum',
          notes: { reason },
        }),
      })
      if (!refundRes.ok) {
        logger.warn(
          { paymentId, status: refundRes.status },
          'Razorpay refund failed; falling back to SIMULATED_VOID'
        )
        return { revertMode: 'SIMULATED_VOID', refundId: simulatedRefundId, amountInr }
      }
      const refundData = (await refundRes.json()) as { id?: string }
      return {
        revertMode: 'REFUNDED',
        refundId: refundData.id ?? null,
        amountInr,
      }
    }

    if (data.status === 'authorized') {
      // Do NOT call /refund on an uncaptured manual hold — it throws 400.
      return { revertMode: 'AUTH_VOIDED', refundId: null, amountInr }
    }

    logger.warn(
      { paymentId, status: data.status },
      'Unexpected Razorpay payment status during revert; falling back to SIMULATED_VOID'
    )
    return { revertMode: 'SIMULATED_VOID', refundId: simulatedRefundId, amountInr }
  } catch (err) {
    logger.warn(
      { err, paymentId },
      'Razorpay escrow revert errored; falling back to SIMULATED_VOID'
    )
    return { revertMode: 'SIMULATED_VOID', refundId: simulatedRefundId, amountInr }
  }
}

// In-memory store for fast hackathon state tracking (backed by DB in production)
export const swapStore = new Map<string, Swap>()

export function createSwapRecord(params: {
  crisisId: string
  pingId: string
  borrowerUnitId: string
  lenderUnitId: string
  sku: string
  tier: 1 | 2 | 3
  partMrpInr: number
  partCondition?: PartCondition
  provenanceNote?: string | null
  machineRiskExposureInr?: number
  paymentStatus?: PaymentStatus
  razorpayPaymentId?: string | null
  deliveryOtp?: string | null
}): Swap {
  const urgencyBountyInr = calculateUrgencyBounty(params.partMrpInr)
  const now = new Date().toISOString()
  const partCondition: PartCondition = params.partCondition ?? 'NEW_WITH_PAPERS'
  const isUsed = partCondition === 'USED_NO_PAPERS'
  const swap: Swap = {
    id: `swp_${randomUUID().slice(0, 8)}`,
    crisisId: params.crisisId,
    pingId: params.pingId,
    borrowerUnitId: params.borrowerUnitId,
    lenderUnitId: params.lenderUnitId,
    sku: params.sku,
    tier: params.tier,
    partMrpInr: params.partMrpInr,
    urgencyBountyInr,
    totalEscrowInr: params.partMrpInr + urgencyBountyInr,
    status: SwapStatus.CONFIRMED,
    partCondition,
    provenanceNote: params.provenanceNote ?? null,
    machineRiskExposureInr: params.machineRiskExposureInr ?? 2500000,
    highMachineRiskWarning: isUsed,
    inspectionStatus: isUsed ? 'PENDING_QUARANTINE' : 'NOT_REQUIRED',
    inspectionResult: null,
    burnInStatus: 'NONE',
    burnInEndsAt: null,
    paymentStatus: params.paymentStatus ?? 'PENDING',
    razorpayPaymentId: params.razorpayPaymentId ?? null,
    razorpayRefundId: null,
    revertMode: null,
    bridgeInsuranceOptIn: false,
    bridgeInsuranceFeeInr: 0,
    bridgeCoverCapInr: 0,
    escrowBreakdown: {
      partMrpInr: params.partMrpInr,
      urgencyBountyInr,
      bridgeInsuranceOptIn: false,
      bridgeInsuranceFeeInr: 0,
      bridgeCoverCapInr: 0,
      totalInr: params.partMrpInr + urgencyBountyInr,
    },
    misrepresentationPenaltyInr: 0,
    damageClaim: null,
    deliveryOtp: params.deliveryOtp ?? generateDeliveryOtp(),
    deliveredAt: null,
    restockPoNumber: null,
    restockEtaHours: null,
    createdAt: now,
    updatedAt: now,
  }
  swapStore.set(swap.id, swap)
  if (process.env.DATABASE_URL) {
    void db
      .insert(swapsTable)
      .values({
        ...swap,
        burnInEndsAt: swap.burnInEndsAt ? new Date(swap.burnInEndsAt) : null,
        deliveredAt: swap.deliveredAt ? new Date(swap.deliveredAt) : null,
        createdAt: new Date(swap.createdAt),
        updatedAt: new Date(swap.updatedAt),
      })
      .onConflictDoNothing({ target: swapsTable.id })
      .catch((err) => {
        logger.error({ err, swapId: swap.id }, 'Failed to insert swap into Postgres DB')
      })
  }
  return swap
}

export function updateSwapRecord(
  swapId: string,
  patch: Partial<Omit<Swap, 'id' | 'createdAt'>>
): Swap {
  const swap = swapStore.get(swapId)
  if (!swap) {
    throw new Error(`Swap not found: ${swapId}`)
  }
  const updated: Swap = {
    ...swap,
    ...patch,
    updatedAt: new Date().toISOString(),
  }
  swapStore.set(swapId, updated)
  if (process.env.DATABASE_URL) {
    void db
      .update(swapsTable)
      .set({
        status: updated.status,
        partCondition: updated.partCondition,
        provenanceNote: updated.provenanceNote,
        machineRiskExposureInr: updated.machineRiskExposureInr,
        highMachineRiskWarning: updated.highMachineRiskWarning,
        inspectionStatus: updated.inspectionStatus,
        inspectionResult: updated.inspectionResult,
        burnInStatus: updated.burnInStatus,
        burnInEndsAt: updated.burnInEndsAt ? new Date(updated.burnInEndsAt) : null,
        paymentStatus: updated.paymentStatus,
        razorpayPaymentId: updated.razorpayPaymentId,
        razorpayRefundId: updated.razorpayRefundId ?? null,
        revertMode: updated.revertMode ?? null,
        bridgeInsuranceOptIn: updated.bridgeInsuranceOptIn ?? false,
        bridgeInsuranceFeeInr: updated.bridgeInsuranceFeeInr ?? 0,
        bridgeCoverCapInr: updated.bridgeCoverCapInr ?? 0,
        escrowBreakdown: updated.escrowBreakdown ?? null,
        misrepresentationPenaltyInr: updated.misrepresentationPenaltyInr ?? 0,
        damageClaim: updated.damageClaim ?? null,
        deliveryOtp: updated.deliveryOtp,
        deliveredAt: updated.deliveredAt ? new Date(updated.deliveredAt) : null,
        restockPoNumber: updated.restockPoNumber,
        restockEtaHours: updated.restockEtaHours,
        updatedAt: new Date(updated.updatedAt),
      })
      .where(eq(swapsTable.id, swapId))
  }
  return updated
}

export function transitionSwapState(swapId: string, nextStatus: SwapStatusValue): Swap {
  const swap = swapStore.get(swapId)
  if (!swap) {
    throw new Error(`Swap not found: ${swapId}`)
  }
  assertValidSwapTransition(swap.status, nextStatus)

  const updated: Swap = {
    ...swap,
    status: nextStatus,
    restockPoNumber:
      nextStatus === SwapStatus.RESTOCK_ORDERED && !swap.restockPoNumber
        ? generateRestockPoNumber()
        : swap.restockPoNumber,
    restockEtaHours:
      nextStatus === SwapStatus.RESTOCK_ORDERED && !swap.restockEtaHours
        ? 48
        : swap.restockEtaHours,
    updatedAt: new Date().toISOString(),
  }
  swapStore.set(swapId, updated)
  if (process.env.DATABASE_URL) {
    void db
      .update(swapsTable)
      .set({
        status: updated.status,
        restockPoNumber: updated.restockPoNumber,
        restockEtaHours: updated.restockEtaHours,
        updatedAt: new Date(updated.updatedAt),
      })
      .where(eq(swapsTable.id, swapId))
  }
  return updated
}
