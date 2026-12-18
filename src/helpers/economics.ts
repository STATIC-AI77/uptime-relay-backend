import type { UnitTypeValue } from '../../contract/types.ts'

export interface DowntimeEconomicsInput {
  etaMinutes: number
  hourlyDowntimeCostInr: number
  partCostInr: number
  oemLeadTimeHours: number
  isBorrowFromFactory: boolean
}

export interface DowntimeEconomicsResult {
  bountyInr: number
  totalCrisisCostInr: number
  oemWaitCostInr: number
  savingsInr: number
}

/**
 * Computes Total Crisis Cost = (ETA_hours * hourly_downtime_cost) + part_cost + bounty,
 * compares against OEM wait loss, and returns rupees saved.
 * Factories lending backup stock receive a 15% Urgency Bounty (min ₹150).
 */
export function calculateDowntimeEconomics(input: DowntimeEconomicsInput): DowntimeEconomicsResult {
  const etaHours = input.etaMinutes / 60
  const bountyInr = input.isBorrowFromFactory
    ? Math.max(150, Math.round(input.partCostInr * 0.15))
    : 0

  const totalCrisisCostInr = Math.round(
    etaHours * input.hourlyDowntimeCostInr + input.partCostInr + bountyInr
  )
  const oemWaitCostInr = Math.round(
    input.oemLeadTimeHours * input.hourlyDowntimeCostInr + input.partCostInr
  )
  const savingsInr = Math.max(0, oemWaitCostInr - totalCrisisCostInr)

  return {
    bountyInr,
    totalCrisisCostInr,
    oemWaitCostInr,
    savingsInr,
  }
}

/**
 * Computes honest probabilistic stock likelihood (0.20 - 0.98) from purchase recency,
 * original quantity, and unit type.
 */
export function scoreGhostInventoryConfidence(params: {
  lastPurchasedAt: Date | null
  estimatedQtyMax: number
  unitType: UnitTypeValue
}): number {
  let score = params.unitType === 'DEALER' ? 0.92 : 0.85

  if (params.lastPurchasedAt) {
    const daysAgo = Math.max(
      0,
      (Date.now() - params.lastPurchasedAt.getTime()) / (1000 * 60 * 60 * 24)
    )
    if (daysAgo > 180) score -= 0.25
    else if (daysAgo > 90) score -= 0.12
    else if (daysAgo > 30) score -= 0.04
  } else {
    score -= 0.15
  }

  if (params.estimatedQtyMax >= 4) score += 0.05
  else if (params.estimatedQtyMax <= 1) score -= 0.08

  return Math.round(Math.min(0.98, Math.max(0.2, score)) * 100) / 100
}
