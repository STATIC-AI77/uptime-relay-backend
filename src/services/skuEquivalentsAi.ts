import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type {
  PartCategoryValue,
  SkuEquivalent,
  SkuEquivalentSuggestion,
} from '../../contract/types.ts'
import { PartCategory } from '../../contract/types.ts'
import { logger } from '../helpers/index.ts'
import { skuEquivalents, skuEquivalentSuggestions } from '../schema.ts'
import { runCloudflareTextJson } from './cloudflareAi.ts'
import { crisisStore } from './crisisSearch.ts'
import { db } from './db/drizzle.ts'
import { SEED_GHOST_INVENTORY } from './db/seedData.ts'
import { swapStore } from './swapStateMachine.ts'

export const suggestionStore = new Map<string, SkuEquivalentSuggestion>()
export const approvedEquivalentsStore: SkuEquivalent[] = []

const VALID_CATEGORIES = new Set<string>(Object.values(PartCategory))

interface AiEquivalentProposal {
  primarySku: string
  equivalentSku: string
  primaryBrand: string
  equivalentBrand: string
  category: PartCategoryValue
  specs: Record<string, string | number>
  compatibilityScore: number
  notes: string
}

export async function suggestEquivalentForSwap(swapId: string): Promise<SkuEquivalentSuggestion> {
  const swap = swapStore.get(swapId)
  if (!swap) {
    throw new Error(`Swap not found: ${swapId}`)
  }

  const crisis = crisisStore.get(swap.crisisId)
  const requestedSku = crisis?.requestedSku ?? swap.sku
  const ghostMatch = SEED_GHOST_INVENTORY.find(
    (g) => g.normalizedSku === swap.sku || g.sku === swap.sku
  )

  const prompt = [
    `A factory requested "${requestedSku}" (${crisis?.partDescription ?? 'industrial spare'}) and resolved the breakdown using "${swap.sku}" (${ghostMatch?.partName ?? swap.sku}, brand: ${ghostMatch?.brand ?? 'GENERIC'}).`,
    'Propose a canonical cross-brand SKU equivalence entry.',
    'Return ONLY a single JSON object (no markdown):',
    '{"primarySku": string, "equivalentSku": string, "primaryBrand": string, "equivalentBrand": string, "category": "BEARING"|"V_BELT"|"PROXIMITY_SENSOR"|"SOLENOID_VALVE"|"VFD_DRIVE"|"HYDRAULIC_VALVE"|"OTHER", "specs": Record<string, string|number>, "compatibilityScore": number, "notes": string}',
  ].join('\n')

  const aiProposal = await runCloudflareTextJson<Partial<AiEquivalentProposal>>(prompt, 5000)

  const category =
    aiProposal?.category && VALID_CATEGORIES.has(aiProposal.category)
      ? aiProposal.category
      : (crisis?.category ?? ghostMatch?.category ?? PartCategory.OTHER)

  const suggestion: SkuEquivalentSuggestion = {
    id: `seq_sug_${randomUUID().slice(0, 8)}`,
    swapId: swap.id,
    primarySku: (aiProposal?.primarySku ?? requestedSku).trim().toUpperCase(),
    equivalentSku: (aiProposal?.equivalentSku ?? swap.sku).trim().toUpperCase(),
    primaryBrand: aiProposal?.primaryBrand ?? 'OEM',
    equivalentBrand: aiProposal?.equivalentBrand ?? ghostMatch?.brand ?? 'GENERIC',
    category,
    specs:
      aiProposal?.specs && typeof aiProposal.specs === 'object'
        ? aiProposal.specs
        : { verifiedViaSwapId: swap.id },
    compatibilityScore:
      typeof aiProposal?.compatibilityScore === 'number'
        ? Math.min(1, Math.max(0.5, aiProposal.compatibilityScore))
        : 0.9,
    notes:
      aiProposal?.notes ?? `Verified by completed swap ${swap.id} (${requestedSku} -> ${swap.sku})`,
    status: 'PENDING',
    createdAt: new Date().toISOString(),
  }

  suggestionStore.set(suggestion.id, suggestion)

  if (process.env.DATABASE_URL) {
    try {
      await db.insert(skuEquivalentSuggestions).values({
        ...suggestion,
        createdAt: new Date(suggestion.createdAt),
      })
    } catch (err) {
      logger.warn({ err }, 'Failed to persist SKU equivalent suggestion to DB')
    }
  }

  return suggestion
}

export async function approveEquivalentSuggestion(
  suggestionId: string
): Promise<{ suggestion: SkuEquivalentSuggestion; equivalent: SkuEquivalent }> {
  const existing = suggestionStore.get(suggestionId)
  if (!existing) {
    throw new Error(`Suggestion not found: ${suggestionId}`)
  }

  const updated: SkuEquivalentSuggestion = {
    ...existing,
    status: 'APPROVED',
  }
  suggestionStore.set(suggestionId, updated)

  const equivalent: SkuEquivalent = {
    id: `eq_${randomUUID().slice(0, 8)}`,
    primarySku: updated.primarySku,
    equivalentSku: updated.equivalentSku,
    primaryBrand: updated.primaryBrand,
    equivalentBrand: updated.equivalentBrand,
    category: updated.category,
    specs: updated.specs,
    compatibilityScore: updated.compatibilityScore,
    notes: updated.notes,
  }
  approvedEquivalentsStore.push(equivalent)

  if (process.env.DATABASE_URL) {
    try {
      await db
        .update(skuEquivalentSuggestions)
        .set({ status: 'APPROVED' })
        .where(eq(skuEquivalentSuggestions.id, suggestionId))
      await db.insert(skuEquivalents).values(equivalent)
    } catch (err) {
      logger.warn({ err }, 'Failed to persist approved SKU equivalent to DB')
    }
  }

  return { suggestion: updated, equivalent }
}
