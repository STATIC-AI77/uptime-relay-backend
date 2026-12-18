import { randomUUID } from 'node:crypto'
import type {
  CrisisRequest,
  CrisisSearchRequest,
  CrisisSearchResponse,
  PartCategoryValue,
  RescueOption,
} from '../../contract/types.ts'
import { RescueTier } from '../../contract/types.ts'
import { calculateDowntimeEconomics, scoreGhostInventoryConfidence } from '../helpers/economics.ts'
import { estimateMidcRunnerEtaMinutes, haversineDistanceKm } from '../helpers/geo.ts'
import { crisisRequests, ghostInventory, skuEquivalents, units } from '../schema.ts'
import { db } from './db/drizzle.ts'
import { SEED_GHOST_INVENTORY, SEED_SKU_EQUIVALENTS, SEED_UNITS } from './db/seedData.ts'

function normalizeSku(sku: string): string {
  return sku.trim().toUpperCase().replace(/\s+/g, '-')
}

/**
 * 3-Tier Survival Waterfall Engine:
 * - Tier 1: Exact SKU matches in nearby factories/dealers
 * - Tier 2: Spec-matched cross-brand equivalents
 * - Tier 3: Local CNC / motor-rewinding fabrication fallback
 * Ranks all options by lowest Total Crisis Cost.
 */
export async function searchCrisisRescueOptions(
  req: CrisisSearchRequest
): Promise<CrisisSearchResponse> {
  const normalizedQuery = normalizeSku(req.querySku)
  const oemLeadTimeHours = req.oemLeadTimeHours ?? 72
  const category: PartCategoryValue = req.category ?? 'BEARING'

  const allUnits = process.env.DATABASE_URL ? await db.select().from(units) : SEED_UNITS
  const allGhost = process.env.DATABASE_URL
    ? await db.select().from(ghostInventory)
    : SEED_GHOST_INVENTORY
  const allEquivalents = process.env.DATABASE_URL
    ? await db.select().from(skuEquivalents)
    : SEED_SKU_EQUIVALENTS

  const requestingUnit = allUnits.find((u) => u.id === req.requestingUnitId) ?? allUnits[0]
  if (!requestingUnit) {
    throw new Error('No seeded units available')
  }

  const crisis: CrisisRequest = {
    id: `crs_${randomUUID().slice(0, 8)}`,
    requestingUnitId: requestingUnit.id,
    requestedSku: normalizedQuery,
    partDescription: req.partDescription ?? `${normalizedQuery} Industrial Spare`,
    category,
    hourlyDowntimeCostInr: req.hourlyDowntimeCostInr,
    oemLeadTimeHours,
    status: 'OPEN',
    createdAt: new Date().toISOString(),
    resolvedAt: null,
  }

  if (process.env.DATABASE_URL) {
    await db.insert(crisisRequests).values({
      ...crisis,
      createdAt: new Date(crisis.createdAt),
      resolvedAt: null,
    })
  }

  const options: RescueOption[] = []
  const unitMap = new Map(allUnits.map((u) => [u.id, u]))

  // Tier 1: Exact SKU matches
  for (const item of allGhost) {
    if (item.unitId === requestingUnit.id) continue
    if (normalizeSku(item.normalizedSku) !== normalizedQuery) continue
    const unit = unitMap.get(item.unitId)
    if (!unit) continue

    const distanceKm = haversineDistanceKm(
      requestingUnit.lat,
      requestingUnit.lng,
      unit.lat,
      unit.lng
    )
    const etaMinutes = estimateMidcRunnerEtaMinutes(distanceKm, false)
    const econ = calculateDowntimeEconomics({
      etaMinutes,
      hourlyDowntimeCostInr: req.hourlyDowntimeCostInr,
      partCostInr: item.unitPriceInr,
      oemLeadTimeHours,
      isBorrowFromFactory: unit.type === 'FACTORY',
    })

    options.push({
      tier: RescueTier.TIER_1_EXACT,
      unit: {
        id: unit.id,
        name: unit.name,
        type: unit.type,
        zone: unit.zone,
        lat: unit.lat,
        lng: unit.lng,
        trustScore: unit.trustScore,
      },
      matchedSku: item.normalizedSku,
      partName: item.partName,
      brand: item.brand,
      distanceKm,
      etaMinutes,
      partCostInr: item.unitPriceInr,
      ...econ,
      confidenceScore: scoreGhostInventoryConfidence({
        lastPurchasedAt: item.lastPurchasedAt ? new Date(item.lastPurchasedAt) : null,
        estimatedQtyMax: item.estimatedQtyMax,
        unitType: unit.type,
      }),
      equivalenceNote: null,
    })
  }

  // Tier 2: Cross-brand equivalent matches
  const equivalentMatches = allEquivalents.filter(
    (eq) =>
      normalizeSku(eq.primarySku) === normalizedQuery ||
      normalizeSku(eq.equivalentSku) === normalizedQuery
  )
  const equivalentSkus = new Map<string, string>()
  for (const eq of equivalentMatches) {
    const targetSku =
      normalizeSku(eq.primarySku) === normalizedQuery
        ? normalizeSku(eq.equivalentSku)
        : normalizeSku(eq.primarySku)
    equivalentSkus.set(targetSku, eq.notes ?? 'Cross-brand drop-in equivalent')
  }

  for (const item of allGhost) {
    if (item.unitId === requestingUnit.id) continue
    const normItemSku = normalizeSku(item.normalizedSku)
    const eqNote = equivalentSkus.get(normItemSku)
    if (!eqNote) continue
    const unit = unitMap.get(item.unitId)
    if (!unit) continue

    const distanceKm = haversineDistanceKm(
      requestingUnit.lat,
      requestingUnit.lng,
      unit.lat,
      unit.lng
    )
    const etaMinutes = estimateMidcRunnerEtaMinutes(distanceKm, false)
    const econ = calculateDowntimeEconomics({
      etaMinutes,
      hourlyDowntimeCostInr: req.hourlyDowntimeCostInr,
      partCostInr: item.unitPriceInr,
      oemLeadTimeHours,
      isBorrowFromFactory: unit.type === 'FACTORY',
    })

    options.push({
      tier: RescueTier.TIER_2_EQUIVALENT,
      unit: {
        id: unit.id,
        name: unit.name,
        type: unit.type,
        zone: unit.zone,
        lat: unit.lat,
        lng: unit.lng,
        trustScore: unit.trustScore,
      },
      matchedSku: item.normalizedSku,
      partName: item.partName,
      brand: item.brand,
      distanceKm,
      etaMinutes,
      partCostInr: item.unitPriceInr,
      ...econ,
      confidenceScore: scoreGhostInventoryConfidence({
        lastPurchasedAt: item.lastPurchasedAt ? new Date(item.lastPurchasedAt) : null,
        estimatedQtyMax: item.estimatedQtyMax,
        unitType: unit.type,
      }),
      equivalenceNote: eqNote,
    })
  }

  // Tier 3: Local CNC / Rewind fabrication fallback
  const fabUnits = allUnits.filter((u) => u.type === 'CNC_WORKSHOP' || u.type === 'REWIND_SHOP')
  for (const unit of fabUnits) {
    const distanceKm = haversineDistanceKm(
      requestingUnit.lat,
      requestingUnit.lng,
      unit.lat,
      unit.lng
    )
    const etaMinutes = estimateMidcRunnerEtaMinutes(distanceKm, true)
    const fabCostInr = unit.type === 'CNC_WORKSHOP' ? 1800 : 2400
    const econ = calculateDowntimeEconomics({
      etaMinutes,
      hourlyDowntimeCostInr: req.hourlyDowntimeCostInr,
      partCostInr: fabCostInr,
      oemLeadTimeHours,
      isBorrowFromFactory: false,
    })

    options.push({
      tier: RescueTier.TIER_3_FABRICATION,
      unit: {
        id: unit.id,
        name: unit.name,
        type: unit.type,
        zone: unit.zone,
        lat: unit.lat,
        lng: unit.lng,
        trustScore: unit.trustScore,
      },
      matchedSku: `CUSTOM-${normalizedQuery}`,
      partName:
        unit.type === 'CNC_WORKSHOP'
          ? `Emergency CNC Machined Bush / Adapter (${normalizedQuery})`
          : `Emergency Motor / Coil Rewind (${normalizedQuery})`,
      brand: 'LOCAL_FAB',
      distanceKm,
      etaMinutes,
      partCostInr: fabCostInr,
      ...econ,
      confidenceScore: 0.95,
      equivalenceNote: 'Local MIDC fabrication/rewind fallback to bridge OEM wait',
    })
  }

  // Rank by lowest Total Crisis Cost
  options.sort((a, b) => a.totalCrisisCostInr - b.totalCrisisCostInr)

  return {
    crisis,
    options,
    summary: {
      exactMatches: options.filter((o) => o.tier === RescueTier.TIER_1_EXACT).length,
      equivalentMatches: options.filter((o) => o.tier === RescueTier.TIER_2_EQUIVALENT).length,
      fabricationMatches: options.filter((o) => o.tier === RescueTier.TIER_3_FABRICATION).length,
      bestSavingsInr: options.length > 0 ? Math.max(...options.map((o) => o.savingsInr)) : 0,
    },
  }
}
