import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { Swap, SwapStatusValue } from '../../contract/types.ts'
import { SwapStatus } from '../../contract/types.ts'
import { swaps as swapsTable } from '../schema.ts'
import { db } from './db/drizzle.ts'

const ALLOWED_TRANSITIONS: Record<SwapStatusValue, SwapStatusValue[]> = {
  OPEN: ['PINGING', 'CANCELLED'],
  PINGING: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['ESCROW_LOCKED', 'CANCELLED'],
  ESCROW_LOCKED: ['RGP_ISSUED', 'CANCELLED'],
  RGP_ISSUED: ['RESTOCK_ORDERED', 'COMPLETED'],
  RESTOCK_ORDERED: ['COMPLETED'],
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
}): Swap {
  const urgencyBountyInr = calculateUrgencyBounty(params.partMrpInr)
  const now = new Date().toISOString()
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
    restockPoNumber: null,
    restockEtaHours: null,
    createdAt: now,
    updatedAt: now,
  }
  swapStore.set(swap.id, swap)
  if (process.env.DATABASE_URL) {
    void db.insert(swapsTable).values({
      ...swap,
      createdAt: new Date(swap.createdAt),
      updatedAt: new Date(swap.updatedAt),
    })
  }
  return swap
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
