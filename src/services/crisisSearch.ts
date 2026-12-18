import { randomUUID } from 'node:crypto'
import type {
  CrisisImageExtraction,
  CrisisRequest,
  CrisisSearchRequest,
  CrisisSearchResponse,
  PartCategoryValue,
  RescueOption,
} from '../../contract/types.ts'
import { PartCategory, RescueTier } from '../../contract/types.ts'
import { logger } from '../helpers/index.ts'
import { calculateDowntimeEconomics, scoreGhostInventoryConfidence } from '../helpers/economics.ts'
import { estimateMidcRunnerEtaMinutes, haversineDistanceKm } from '../helpers/geo.ts'
import { crisisRequests, ghostInventory, skuEquivalents, units } from '../schema.ts'
import {
  embedTextWithCloudflare,
  queryVectorize,
  runCloudflareTextJson,
  runCloudflareVisionJson,
} from './cloudflareAi.ts'
import { db } from './db/drizzle.ts'
import { SEED_GHOST_INVENTORY, SEED_SKU_EQUIVALENTS, SEED_UNITS } from './db/seedData.ts'
import { approvedEquivalentsStore } from './skuEquivalentsAi.ts'

function normalizeSku(sku: string): string {
  return sku.trim().toUpperCase().replace(/\s+/g, '-')
}

const dirtySkuCache = new Map<string, Array<{ id: string; note: string }>>()

async function findDirtySkuFallbackMatches(
  query: string,
  allGhost: Array<{
    id: string
    sku: string
    normalizedSku: string
    partName: string
    brand: string
  }>
): Promise<Array<{ id: string; note: string }>> {
  const cacheKey = query.trim().toLowerCase()
  const cached = dirtySkuCache.get(cacheKey)
  if (cached) return cached

  // 1. Fast code-only token overlap fallback
  const tokens = cacheKey.split(/[^a-z0-9]+/).filter((t) => t.length >= 2)
  const tokenMatches = allGhost
    .filter((item) => {
      const hay = `${item.sku} ${item.normalizedSku} ${item.partName} ${item.brand}`.toLowerCase()
      return tokens.some((t) => hay.includes(t))
    })
    .slice(0, 3)
    .map((item) => ({
      id: item.id,
      note: `Fuzzy shopfloor match for "${query}"`,
    }))

  if (
    tokenMatches.length > 0 ||
    !process.env.CLOUDFLARE_API_TOKEN ||
    !process.env.CLOUDFLARE_ACCOUNT_ID
  ) {
    dirtySkuCache.set(cacheKey, tokenMatches)
    return tokenMatches
  }

  // 2. Cloudflare Vectorize semantic search (@cf/baai/bge-m3) if configured
  if (process.env.CLOUDFLARE_VECTORIZE_INDEX) {
    const vec = await embedTextWithCloudflare(query)
    if (vec) {
      const matches = await queryVectorize(vec, 3)
      if (matches && matches.length > 0) {
        const vecResults = matches.map((m) => ({
          id: m.id,
          note: `Vectorize semantic match (${Math.round(m.score * 100)}% similarity)`,
        }))
        dirtySkuCache.set(cacheKey, vecResults)
        return vecResults
      }
    }
  }

  // 3. Semantic LLM fallback via Cloudflare Workers AI (@cf/qwen/qwen3-30b-a3b-fp8)
  const catalog = allGhost
    .slice(0, 30)
    .map((g) => `${g.id}: ${g.partName} (${g.normalizedSku}, ${g.brand})`)
    .join('\n')

  const parsed = await runCloudflareTextJson<Array<{ id: string; note: string }>>(
    `Match the messy industrial part query "${query}" to up to 2 items from this catalog:\n${catalog}\nReturn ONLY a JSON array of {"id": string, "note": string} with a brief engineering compatibility reason.`,
    5000
  )
  const valid = Array.isArray(parsed) ? parsed.slice(0, 2) : []
  dirtySkuCache.set(cacheKey, valid)
  return valid
}

export const crisisStore = new Map<string, CrisisRequest>()

const VALID_CATEGORIES = new Set<string>(Object.values(PartCategory))

async function identifyPartFromCrisisPhoto(
  imageBase64: string,
  hintDescription?: string
): Promise<CrisisImageExtraction | null> {
  const prompt = [
    'Identify the broken industrial spare part, bearing, belt, sensor, valve, or motor nameplate in this photo.',
    hintDescription ? `Operator note: "${hintDescription}".` : '',
    'Return ONLY a single JSON object (no markdown):',
    '{"extractedSku": string, "partName": string, "brand": string | null, "category": "BEARING"|"V_BELT"|"PROXIMITY_SENSOR"|"SOLENOID_VALVE"|"VFD_DRIVE"|"HYDRAULIC_VALVE"|"OTHER", "specs": Record<string, string|number>, "confidence": number}',
  ]
    .filter(Boolean)
    .join('\n')

  const extracted = await runCloudflareVisionJson<Partial<CrisisImageExtraction>>(
    prompt,
    imageBase64,
    15000
  )
  if (!extracted || typeof extracted.extractedSku !== 'string' || !extracted.extractedSku.trim()) {
    return null
  }

  const category =
    typeof extracted.category === 'string' && VALID_CATEGORIES.has(extracted.category)
      ? (extracted.category as PartCategoryValue)
      : PartCategory.OTHER

  return {
    extractedSku: normalizeSku(extracted.extractedSku),
    partName: extracted.partName ?? extracted.extractedSku,
    brand: extracted.brand ?? null,
    category,
    specs: extracted.specs && typeof extracted.specs === 'object' ? extracted.specs : {},
    confidence:
      typeof extracted.confidence === 'number'
        ? Math.min(1, Math.max(0, extracted.confidence))
        : 0.8,
  }
}

/**
 * 3-Tier Survival Waterfall Engine:
 * - Tier 0 (optional): Snap & Search vision extraction from broken part photo
 * - Tier 1: Exact SKU matches in nearby factories/dealers
 * - Tier 2: Spec-matched cross-brand equivalents (plus Vectorize/LLM dirty-SKU fallback)
 * - Tier 3: Local CNC / motor-rewinding fabrication fallback
 * Ranks all options by lowest Total Crisis Cost.
 */
export async function searchCrisisRescueOptions(
  req: CrisisSearchRequest
): Promise<CrisisSearchResponse> {
  const aiExtraction = req.imageBase64
    ? await identifyPartFromCrisisPhoto(req.imageBase64, req.partDescription)
    : null

  const rawQuery =
    req.querySku?.trim() ||
    aiExtraction?.extractedSku ||
    req.partDescription?.trim() ||
    'UNKNOWN-PART'
  const normalizedQuery = normalizeSku(rawQuery)
  const oemLeadTimeHours = req.oemLeadTimeHours ?? 72
  const category: PartCategoryValue = req.category ?? aiExtraction?.category ?? 'BEARING'

  const allUnits = process.env.DATABASE_URL ? await db.select().from(units) : SEED_UNITS
  const allGhost = process.env.DATABASE_URL
    ? await db.select().from(ghostInventory)
    : SEED_GHOST_INVENTORY
  const allEquivalents = process.env.DATABASE_URL
    ? await db.select().from(skuEquivalents)
    : [...SEED_SKU_EQUIVALENTS, ...approvedEquivalentsStore]

  const requestingUnit = allUnits.find((u) => u.id === req.requestingUnitId) ?? allUnits[0]
  if (!requestingUnit) {
    throw new Error('No seeded units available')
  }

  const crisis: CrisisRequest = {
    id: `crs_${randomUUID().slice(0, 8)}`,
    requestingUnitId: requestingUnit.id,
    requestedSku: normalizedQuery,
    partDescription:
      req.partDescription ?? aiExtraction?.partName ?? `${normalizedQuery} Industrial Spare`,
    category,
    hourlyDowntimeCostInr: req.hourlyDowntimeCostInr,
    oemLeadTimeHours,
    status: 'OPEN',
    createdAt: new Date().toISOString(),
    resolvedAt: null,
  }
  crisisStore.set(crisis.id, crisis)

  if (process.env.DATABASE_URL) {
    try {
      await db.insert(crisisRequests).values({
        ...crisis,
        createdAt: new Date(crisis.createdAt),
        resolvedAt: null,
      })
    } catch (err) {
      logger.warn({ err }, 'Failed to persist crisis request to DB')
    }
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

  // Tier 2.5: Dirty-SKU semantic/fuzzy fallback if Tier 1 & Tier 2 found 0 matches
  if (options.length === 0) {
    const dirtyMatches = await findDirtySkuFallbackMatches(rawQuery, allGhost)
    for (const match of dirtyMatches) {
      const item = allGhost.find((g) => g.id === match.id)
      if (!item || item.unitId === requestingUnit.id) continue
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
        equivalenceNote: match.note,
      })
    }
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
    aiExtraction,
    summary: {
      exactMatches: options.filter((o) => o.tier === RescueTier.TIER_1_EXACT).length,
      equivalentMatches: options.filter((o) => o.tier === RescueTier.TIER_2_EQUIVALENT).length,
      fabricationMatches: options.filter((o) => o.tier === RescueTier.TIER_3_FABRICATION).length,
      bestSavingsInr: options.length > 0 ? Math.max(...options.map((o) => o.savingsInr)) : 0,
    },
  }
}
