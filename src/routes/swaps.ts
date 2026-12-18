import { randomUUID } from 'node:crypto'
import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { RealtimeEvents } from '../../contract/events.ts'
import { SwapStatus } from '../../contract/types.ts'
import { publishToCrisis, publishToUnit } from '../services/realtime.ts'
import {
  approveEquivalentSuggestion,
  suggestEquivalentForSwap,
  suggestionStore,
} from '../services/skuEquivalentsAi.ts'
import { createSwapRecord, transitionSwapState } from '../services/swapStateMachine.ts'

const createSwapSchema = z.object({
  crisisId: z.string().min(1),
  pingId: z.string().min(1),
  borrowerUnitId: z.string().min(1),
  lenderUnitId: z.string().min(1),
  sku: z.string().min(1),
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  partMrpInr: z.number().positive(),
})

const transitionSchema = z.object({
  nextStatus: z.enum([
    'OPEN',
    'PINGING',
    'CONFIRMED',
    'ESCROW_LOCKED',
    'RGP_ISSUED',
    'RESTOCK_ORDERED',
    'COMPLETED',
    'CANCELLED',
  ]),
})

const shelfPhotoSchema = z.object({
  pingId: z.string().min(1),
  imageBase64: z.string().min(1),
})

export const swapsRouter = Router()

/** POST /api/swaps — Create Atomic Borrow-and-Replace swap */
swapsRouter.post('/swaps', async (req: Request, res: Response) => {
  const parsed = createSwapSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid swap payload', details: parsed.error.issues })
    return
  }

  const swap = createSwapRecord(parsed.data)
  await publishToCrisis(swap.crisisId, {
    event: RealtimeEvents.SWAP_STATUS_CHANGED,
    swap,
    previousStatus: SwapStatus.PINGING,
    newStatus: swap.status,
  })

  res.status(201).json({ swap })
})

/** POST /api/swaps/:id/transition — Advance swap state machine */
swapsRouter.post('/swaps/:id/transition', async (req: Request, res: Response) => {
  const swapId = String(req.params.id)
  const parsed = transitionSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid transition payload', details: parsed.error.issues })
    return
  }

  try {
    const updated = transitionSwapState(swapId, parsed.data.nextStatus)
    await publishToCrisis(updated.crisisId, {
      event: RealtimeEvents.SWAP_STATUS_CHANGED,
      swap: updated,
      previousStatus: updated.status,
      newStatus: parsed.data.nextStatus,
    })
    await publishToUnit(updated.lenderUnitId, {
      event: RealtimeEvents.SWAP_STATUS_CHANGED,
      swap: updated,
      previousStatus: updated.status,
      newStatus: parsed.data.nextStatus,
    })
    res.status(200).json({ swap: updated })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Transition failed'
    res.status(400).json({ error: message })
  }
})

/** POST /api/uploads/shelf-photo — Lightweight shelf-photo upload returning an image URL */
swapsRouter.post('/uploads/shelf-photo', (req: Request, res: Response) => {
  const parsed = shelfPhotoSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid shelf photo payload', details: parsed.error.issues })
    return
  }

  const photoId = randomUUID().slice(0, 8)
  const imageUrl = `https://storage.uptimerelay.local/shelf-photos/${parsed.data.pingId}-${photoId}.jpg`
  res.status(201).json({ imageUrl })
})

/** POST /api/swaps/:id/suggest-equivalent — AI-suggested sku_equivalents from swap */
swapsRouter.post('/swaps/:id/suggest-equivalent', async (req: Request, res: Response) => {
  const swapId = String(req.params.id)
  try {
    const suggestion = await suggestEquivalentForSwap(swapId)
    res.status(201).json({ suggestion })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to suggest equivalent'
    res.status(404).json({ error: message })
  }
})

/** GET /api/equivalents/suggestions — List AI-proposed SKU equivalent mappings */
swapsRouter.get('/equivalents/suggestions', (_req: Request, res: Response) => {
  res.status(200).json({ suggestions: Array.from(suggestionStore.values()) })
})

/** POST /api/equivalents/suggestions/:id/approve — Approve suggestion into sku_equivalents */
swapsRouter.post('/equivalents/suggestions/:id/approve', async (req: Request, res: Response) => {
  const suggestionId = String(req.params.id)
  try {
    const result = await approveEquivalentSuggestion(suggestionId)
    res.status(200).json(result)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to approve suggestion'
    res.status(404).json({ error: message })
  }
})
