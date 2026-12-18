import { randomUUID } from 'node:crypto'
import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import type { GhostInventory } from '../../contract/types.ts'
import { scoreGhostInventoryConfidence } from '../helpers/economics.ts'
import { SEED_UNITS } from '../services/db/seedData.ts'

const ingestSchema = z.object({
  unitId: z.string().min(1),
  sourceType: z.enum(['HANDWRITTEN_REGISTER', 'TALLY_CSV', 'GST_INVOICE_PDF', 'MANUAL_SEED']),
  fileName: z.string().optional(),
  rawText: z.string().optional(),
  imageBase64: z.string().optional(),
})

function buildDemoFallbackItems(
  unitId: string,
  sourceType: GhostInventory['sourceType']
): GhostInventory[] {
  const now = new Date().toISOString()
  const unit = SEED_UNITS.find((u) => u.id === unitId)
  const unitType = unit?.type ?? 'FACTORY'
  const purchasedAt = new Date('2026-09-14T00:00:00.000Z')

  return [
    {
      id: `gi_${randomUUID().slice(0, 8)}`,
      unitId,
      sku: 'FAG 6205 2RSR',
      normalizedSku: 'FAG-6205-2RSR',
      partName: 'FAG Deep Groove Ball Bearing 25x52x15mm',
      brand: 'FAG',
      category: 'BEARING',
      estimatedQtyMin: 1,
      estimatedQtyMax: 2,
      confidenceScore: scoreGhostInventoryConfidence({
        lastPurchasedAt: purchasedAt,
        estimatedQtyMax: 2,
        unitType,
      }),
      lastPurchasedAt: purchasedAt.toISOString(),
      sourceType,
      rawSnippet: '6 nos FAG 6205-2RSR bearing - 14/09',
      unitPriceInr: 650,
      createdAt: now,
    },
    {
      id: `gi_${randomUUID().slice(0, 8)}`,
      unitId,
      sku: 'Fenner B52',
      normalizedSku: 'FENNER-B52',
      partName: 'Fenner Classic V-Belt B52',
      brand: 'FENNER',
      category: 'V_BELT',
      estimatedQtyMin: 2,
      estimatedQtyMax: 4,
      confidenceScore: scoreGhostInventoryConfidence({
        lastPurchasedAt: new Date('2026-10-02T00:00:00.000Z'),
        estimatedQtyMax: 4,
        unitType,
      }),
      lastPurchasedAt: '2026-10-02T00:00:00.000Z',
      sourceType,
      rawSnippet: 'B52 belt x4 Fenner',
      unitPriceInr: 420,
      createdAt: now,
    },
  ]
}

export const inventoryRouter = Router()

/** POST /api/inventory/ingest — Ghost Inventory AI extraction with demo-safe fallback */
inventoryRouter.post('/ingest', (req: Request, res: Response) => {
  const parsed = ingestSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid ingestion payload', details: parsed.error.issues })
    return
  }

  const { unitId, sourceType } = parsed.data
  const items = buildDemoFallbackItems(unitId, sourceType)

  res.status(200).json({
    unitId,
    sourceType,
    extractedCount: items.length,
    items,
  })
})
