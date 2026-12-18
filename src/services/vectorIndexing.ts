import type { GhostInventory } from '../../contract/types.ts'
import { embedTextsWithCloudflare, upsertVectorize } from './cloudflareAi.ts'

/**
 * Embeds newly ingested ghost inventory items with @cf/baai/bge-m3 and
 * upserts them into Cloudflare Vectorize for semantic crisis search.
 */
export async function indexGhostInventoryVectors(items: GhostInventory[]): Promise<number> {
  if (items.length === 0) return 0

  const texts = items.map((item) =>
    [item.normalizedSku, item.partName, item.brand, item.category, item.rawSnippet ?? '']
      .filter(Boolean)
      .join(' ')
  )

  const vectors = await embedTextsWithCloudflare(texts)
  if (!vectors || vectors.length !== items.length) return 0

  const records = items.map((item, idx) => ({
    id: item.id,
    values: vectors[idx]!,
    metadata: {
      unitId: item.unitId,
      normalizedSku: item.normalizedSku,
      partName: item.partName,
      brand: item.brand,
      category: item.category,
    },
  }))

  return upsertVectorize(records)
}
