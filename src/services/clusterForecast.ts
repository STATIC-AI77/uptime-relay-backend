import type {
  ClusterPool,
  ClusterPoolRecommendation,
  CrisisRequest,
  IndustrialZoneValue,
  PartCategoryValue,
  Unit,
} from '../../contract/types.ts'
import { PartCategory } from '../../contract/types.ts'
import { crisisRequests, ghostInventory } from '../schema.ts'
import { runCloudflareTextJson } from './cloudflareAi.ts'
import { crisisStore } from './crisisSearch.ts'
import { db } from './db/drizzle.ts'
import { SEED_GHOST_INVENTORY } from './db/seedData.ts'
import { swapStore } from './swapStateMachine.ts'

export const customClusterPoolsStore: ClusterPool[] = []

export async function generateClusterPoolRecommendations(params: {
  zone: IndustrialZoneValue
  existingPools: ClusterPool[]
  allUnits: Array<Pick<Unit, 'id' | 'name' | 'type' | 'zone'>>
}): Promise<ClusterPoolRecommendation[]> {
  const zoneUnits = params.allUnits.filter((u) => u.zone === params.zone)
  const zoneUnitIds = new Set(zoneUnits.map((u) => u.id))
  const existingSkus = new Set(params.existingPools.map((p) => p.sku.toUpperCase()))

  const anchorDealer =
    zoneUnits.find((u) => u.type === 'DEALER') ??
    params.allUnits.find((u) => u.type === 'DEALER') ??
    zoneUnits[0] ??
    params.allUnits[0]

  const allCrises: CrisisRequest[] = process.env.DATABASE_URL
    ? ((await db.select().from(crisisRequests)) as unknown as CrisisRequest[])
    : Array.from(crisisStore.values())

  const allGhost = process.env.DATABASE_URL
    ? await db.select().from(ghostInventory)
    : SEED_GHOST_INVENTORY

  // Aggregate SKU frequency & downtime cost across zone crises and swaps
  const skuStats = new Map<
    string,
    {
      sku: string
      partName: string
      category: PartCategoryValue
      count: number
      totalDowntimeInr: number
      units: Set<string>
    }
  >()

  for (const c of allCrises) {
    if (!zoneUnitIds.has(c.requestingUnitId)) continue
    const key = c.requestedSku.toUpperCase()
    if (existingSkus.has(key)) continue
    const entry = skuStats.get(key) ?? {
      sku: key,
      partName: c.partDescription,
      category: c.category,
      count: 0,
      totalDowntimeInr: 0,
      units: new Set<string>(),
    }
    entry.count += 1
    entry.totalDowntimeInr += c.hourlyDowntimeCostInr
    entry.units.add(c.requestingUnitId)
    skuStats.set(key, entry)
  }

  for (const s of swapStore.values()) {
    if (!zoneUnitIds.has(s.borrowerUnitId)) continue
    const key = s.sku.toUpperCase()
    if (existingSkus.has(key)) continue
    const entry = skuStats.get(key) ?? {
      sku: key,
      partName: `${key} Industrial Spare`,
      category: PartCategory.OTHER,
      count: 0,
      totalDowntimeInr: 0,
      units: new Set<string>(),
    }
    entry.count += 1
    entry.units.add(s.borrowerUnitId)
    skuStats.set(key, entry)
  }

  // If no live crises/swaps yet, surface high-criticality SKUs from zone ghost inventory
  if (skuStats.size === 0) {
    for (const g of allGhost) {
      if (!zoneUnitIds.has(g.unitId)) continue
      const key = g.normalizedSku.toUpperCase()
      if (existingSkus.has(key)) continue
      const entry = skuStats.get(key) ?? {
        sku: key,
        partName: g.partName,
        category: g.category,
        count: 1,
        totalDowntimeInr: 18000,
        units: new Set<string>(),
      }
      entry.units.add(g.unitId)
      skuStats.set(key, entry)
    }
  }

  const candidates = Array.from(skuStats.values())
    .sort((a, b) => b.count * 10000 + b.totalDowntimeInr - (a.count * 10000 + a.totalDowntimeInr))
    .slice(0, 3)

  if (candidates.length === 0 || !anchorDealer) return []

  const aiRationales = await runCloudflareTextJson<Array<{ sku: string; rationale: string }>>(
    `Given these industrial breakdown SKUs in ${params.zone}: ${JSON.stringify(
      candidates.map((c) => ({ sku: c.sku, partName: c.partName, count: c.count }))
    )}. Return ONLY a JSON array of {"sku": string, "rationale": string} explaining why co-owning safety stock reduces downtime.`,
    4500
  )
  const rationaleMap = new Map(
    (Array.isArray(aiRationales) ? aiRationales : []).map((r) => [
      r.sku?.toUpperCase(),
      r.rationale,
    ])
  )

  return candidates.map((c) => {
    const ghostRef = allGhost.find((g) => g.normalizedSku.toUpperCase() === c.sku)
    const unitCostInr = ghostRef?.unitPriceInr ?? 2800
    const affectedUnitsCount = Math.max(3, c.units.size + 2)
    const recommendedQty = Math.max(2, Math.min(6, c.count + 1))
    const perUnitContributionInr = Math.round((unitCostInr * recommendedQty) / affectedUnitsCount)

    return {
      zone: params.zone,
      sku: c.sku,
      partName: c.partName,
      category: c.category,
      recommendedQty,
      affectedUnitsCount,
      predictedBreakdownsNext90Days: Math.max(2, c.count * 2),
      estimatedUnitCostInr: unitCostInr,
      perUnitContributionInr,
      anchorDealerUnitId: anchorDealer.id,
      anchorDealerName: anchorDealer.name,
      rationale:
        rationaleMap.get(c.sku) ??
        `Co-owning ${recommendedQty} units of ${c.sku} across ${affectedUnitsCount} ${params.zone} factories cuts emergency downtime wait.`,
    }
  })
}
