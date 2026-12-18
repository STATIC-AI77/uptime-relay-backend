import type { Ping, RankedPingTarget, Unit } from '../../contract/types.ts'
import { estimateMidcRunnerEtaMinutes, haversineDistanceKm } from '../helpers/geo.ts'
import { units as unitsTable } from '../schema.ts'
import { db } from './db/drizzle.ts'
import { SEED_UNITS } from './db/seedData.ts'

/**
 * Ranks candidate units for 60-second Silent Radar Pings by predicted acceptance
 * likelihood and response speed, using historical ping outcomes, Trust Score,
 * distance/ETA, and current shift hours (IST).
 */
export async function rankPingTargets(params: {
  targetUnitIds: string[]
  requestingUnitId?: string
  recentPings: Ping[]
  now?: Date
}): Promise<RankedPingTarget[]> {
  const allUnits: Unit[] = process.env.DATABASE_URL
    ? ((await db.select().from(unitsTable)) as unknown as Unit[])
    : SEED_UNITS

  const unitMap = new Map(allUnits.map((u) => [u.id, u]))
  const requestingUnit = params.requestingUnitId ? unitMap.get(params.requestingUnitId) : undefined

  const now = params.now ?? new Date()
  // Approximate IST hour (UTC+5:30)
  const istHour = (now.getUTCHours() + 5 + Math.floor((now.getUTCMinutes() + 30) / 60)) % 24
  const isDayShift = istHour >= 8 && istHour < 20
  const shiftBonus = isDayShift ? 0.08 : -0.05

  const ranked = params.targetUnitIds.map((unitId) => {
    const unit = unitMap.get(unitId)
    const trustScore = unit?.trustScore ?? 75
    const unitPings = params.recentPings.filter((p) => p.targetUnitId === unitId)
    const responded = unitPings.filter((p) => p.status === 'CONFIRMED' || p.status === 'DECLINED')
    const confirmed = unitPings.filter((p) => p.status === 'CONFIRMED')

    const historicalRate =
      responded.length > 0
        ? confirmed.length / responded.length
        : unit?.type === 'DEALER'
          ? 0.85
          : 0.72

    const distanceKm =
      requestingUnit && unit
        ? haversineDistanceKm(requestingUnit.lat, requestingUnit.lng, unit.lat, unit.lng)
        : 3.5
    const etaMinutes = estimateMidcRunnerEtaMinutes(distanceKm, false)
    const proximityScore = Math.max(0.2, 1 - distanceKm / 25)

    const rawScore =
      0.45 * (trustScore / 100) + 0.35 * historicalRate + 0.2 * proximityScore + shiftBonus
    const acceptanceScore = Number(Math.min(0.99, Math.max(0.1, rawScore)).toFixed(2))
    const estimatedResponseMinutes = Math.max(
      2,
      Math.round(etaMinutes * (1.2 - acceptanceScore * 0.5))
    )

    const reasons: string[] = [`Trust ${trustScore}/100`]
    if (responded.length > 0) {
      reasons.push(`${confirmed.length}/${responded.length} recent pings confirmed`)
    }
    reasons.push(isDayShift ? 'Day shift active' : 'Night shift')

    return {
      unitId,
      unitName: unit?.name ?? unitId,
      acceptanceScore,
      estimatedResponseMinutes,
      trustScore,
      reason: reasons.join(' · '),
    }
  })

  ranked.sort((a, b) => b.acceptanceScore - a.acceptanceScore)
  return ranked
}
