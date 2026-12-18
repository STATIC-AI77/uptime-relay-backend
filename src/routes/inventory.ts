import { randomUUID } from 'node:crypto'
import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import type { GhostInventory, PartCategoryValue } from '../../contract/types.ts'
import { scoreGhostInventoryConfidence } from '../helpers/economics.ts'
import { logger } from '../helpers/index.ts'
import { ghostInventory } from '../schema.ts'
import { db } from '../services/db/drizzle.ts'
import { SEED_GHOST_INVENTORY, SEED_UNITS } from '../services/db/seedData.ts'
import { uploadMaterialImage } from '../services/storage.ts'

const manualInventoryStore: GhostInventory[] = []

const createInventorySchema = z.object({
  unitId: z.string().min(1),
  sku: z.string().min(1),
  partName: z.string().min(1),
  brand: z.string().min(1),
  category: z.enum([
    'BEARING',
    'V_BELT',
    'PROXIMITY_SENSOR',
    'SOLENOID_VALVE',
    'VFD_DRIVE',
    'HYDRAULIC_VALVE',
    'OTHER',
  ]),
  quantity: z.number().int().positive().default(1),
  unitPriceInr: z.number().positive(),
  images: z
    .array(
      z.object({
        base64: z.string().min(1),
        mimeType: z.string().optional(),
      })
    )
    .max(5)
    .optional(),
})

const ingestSchema = z.object({
  unitId: z.string().min(1),
  sourceType: z.enum(['HANDWRITTEN_REGISTER', 'TALLY_CSV', 'GST_INVOICE_PDF', 'MANUAL_SEED']),
  fileName: z.string().optional(),
  rawText: z.string().optional(),
  imageBase64: z.string().optional(),
})

interface ExtractedPart {
  sku: string
  partName: string
  brand: string
  category: PartCategoryValue
  estimatedQtyMin: number
  estimatedQtyMax: number
  lastPurchasedAt: string | null
  rawSnippet: string | null
  unitPriceInr: number
}

function normalizeSku(sku: string): string {
  return sku.trim().toUpperCase().replace(/\s+/g, '-')
}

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

async function extractWithGemini(params: {
  unitId: string
  sourceType: GhostInventory['sourceType']
  rawText?: string
  imageBase64?: string
}): Promise<GhostInventory[] | null> {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey || (!params.rawText && !params.imageBase64)) return null

  const parts: Array<Record<string, unknown>> = [
    {
      text: `Extract industrial spare parts from this ${params.sourceType} into a JSON array of objects with keys: sku, partName, brand, category (BEARING|V_BELT|PROXIMITY_SENSOR|SOLENOID_VALVE|VFD_DRIVE|HYDRAULIC_VALVE|OTHER), estimatedQtyMin (int), estimatedQtyMax (int), lastPurchasedAt (ISO string or null), rawSnippet (string), unitPriceInr (int). Return ONLY valid JSON array.`,
    },
  ]

  if (params.rawText) {
    parts.push({ text: params.rawText })
  }
  if (params.imageBase64) {
    const cleaned = params.imageBase64.replace(/^data:image\/\w+;base64,/, '')
    parts.push({
      inlineData: {
        mimeType: 'image/jpeg',
        data: cleaned,
      },
    })
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 8000)

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: { responseMimeType: 'application/json' },
        }),
        signal: controller.signal,
      }
    )

    if (!response.ok) return null
    const data = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>
    }
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text
    if (!text) return null

    const extracted = JSON.parse(text) as ExtractedPart[]
    if (!Array.isArray(extracted) || extracted.length === 0) return null

    const unit = SEED_UNITS.find((u) => u.id === params.unitId)
    const unitType = unit?.type ?? 'FACTORY'
    const now = new Date().toISOString()

    return extracted.map((item) => ({
      id: `gi_${randomUUID().slice(0, 8)}`,
      unitId: params.unitId,
      sku: item.sku,
      normalizedSku: normalizeSku(item.sku),
      partName: item.partName,
      brand: item.brand,
      category: item.category,
      estimatedQtyMin: item.estimatedQtyMin ?? 1,
      estimatedQtyMax: item.estimatedQtyMax ?? 2,
      confidenceScore: scoreGhostInventoryConfidence({
        lastPurchasedAt: item.lastPurchasedAt ? new Date(item.lastPurchasedAt) : null,
        estimatedQtyMax: item.estimatedQtyMax ?? 2,
        unitType,
      }),
      lastPurchasedAt: item.lastPurchasedAt ?? null,
      sourceType: params.sourceType,
      rawSnippet: item.rawSnippet ?? null,
      unitPriceInr: item.unitPriceInr ?? 500,
      createdAt: now,
    }))
  } catch (err) {
    logger.warn({ err }, 'Gemini extraction failed, using demo-safe fallback')
    return null
  } finally {
    clearTimeout(timeout)
  }
}

export const inventoryRouter = Router()

/** GET /api/inventory — Browse all available industrial materials across all orgs */
inventoryRouter.get('/', async (req: Request, res: Response) => {
  const unitIdFilter = typeof req.query.unitId === 'string' ? req.query.unitId : undefined
  const categoryFilter = typeof req.query.category === 'string' ? req.query.category : undefined

  const items: GhostInventory[] = process.env.DATABASE_URL
    ? (await db.select().from(ghostInventory)).map((row) => ({
        ...row,
        lastPurchasedAt: row.lastPurchasedAt ? row.lastPurchasedAt.toISOString() : null,
        createdAt: row.createdAt.toISOString(),
      }))
    : [...SEED_GHOST_INVENTORY, ...manualInventoryStore]

  const filtered = items.filter((item) => {
    if (unitIdFilter && item.unitId !== unitIdFilter) return false
    if (categoryFilter && item.category !== categoryFilter) return false
    return true
  })

  res.status(200).json({ count: filtered.length, items: filtered })
})

/** POST /api/inventory — Manually list an available industrial material (with optional image) */
inventoryRouter.post('/', async (req: Request, res: Response) => {
  const parsed = createInventorySchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid inventory item payload', details: parsed.error.issues })
    return
  }

  const now = new Date().toISOString()
  const imageUrls: string[] = []
  if (parsed.data.images && parsed.data.images.length > 0) {
    for (const img of parsed.data.images) {
      const url = await uploadMaterialImage({
        orgId: parsed.data.unitId,
        itemName: parsed.data.partName,
        imageBase64: img.base64,
        contentType: img.mimeType,
      })
      imageUrls.push(url)
    }
  }

  const item: GhostInventory = {
    id: `gi_${randomUUID().slice(0, 8)}`,
    unitId: parsed.data.unitId,
    sku: parsed.data.sku,
    normalizedSku: normalizeSku(parsed.data.sku),
    partName: parsed.data.partName,
    brand: parsed.data.brand,
    category: parsed.data.category,
    estimatedQtyMin: parsed.data.quantity,
    estimatedQtyMax: parsed.data.quantity,
    confidenceScore: 0.98,
    lastPurchasedAt: now,
    sourceType: 'MANUAL_SEED',
    rawSnippet: imageUrls.length > 0 ? JSON.stringify(imageUrls) : null,
    unitPriceInr: parsed.data.unitPriceInr,
    createdAt: now,
  }

  manualInventoryStore.push(item)

  if (process.env.DATABASE_URL) {
    try {
      await db
        .insert(ghostInventory)
        .values({
          ...item,
          lastPurchasedAt: new Date(now),
          createdAt: new Date(now),
        })
        .onConflictDoNothing({ target: ghostInventory.id })
    } catch (err) {
      logger.warn({ err }, 'Failed to persist manual inventory item to DB')
    }
  }

  res.status(201).json({ item, imageUrls })
})

/** POST /api/inventory/ingest — Ghost Inventory AI extraction with demo-safe fallback */
inventoryRouter.post('/ingest', async (req: Request, res: Response) => {
  const parsed = ingestSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid ingestion payload', details: parsed.error.issues })
    return
  }

  const { unitId, sourceType, rawText, imageBase64 } = parsed.data
  const llmItems = await extractWithGemini({ unitId, sourceType, rawText, imageBase64 })
  const items = llmItems ?? buildDemoFallbackItems(unitId, sourceType)

  if (process.env.DATABASE_URL) {
    try {
      for (const item of items) {
        await db
          .insert(ghostInventory)
          .values({
            ...item,
            lastPurchasedAt: item.lastPurchasedAt ? new Date(item.lastPurchasedAt) : null,
            createdAt: new Date(item.createdAt),
          })
          .onConflictDoNothing({ target: ghostInventory.id })
      }
    } catch (err) {
      logger.warn({ err }, 'Failed to persist ingested ghost inventory to DB')
    }
  }

  res.status(200).json({
    unitId,
    sourceType,
    extractedCount: items.length,
    items,
  })
})
