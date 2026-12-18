import { eq } from 'drizzle-orm'
import { createHmac, randomUUID } from 'node:crypto'
import { Router, type Request, type Response } from 'express'
import { RealtimeEvents } from '../../contract/events.ts'
import type { GatePass } from '../../contract/types.ts'
import { gatePasses as gatePassesTable } from '../schema.ts'
import { db } from '../services/db/drizzle.ts'
import { SEED_UNITS } from '../services/db/seedData.ts'
import { publishToCrisis, publishToUnit } from '../services/realtime.ts'
import { swapStore } from '../services/swapStateMachine.ts'

export const gatePassStore = new Map<string, GatePass>()

function signRgpToken(rgpNumber: string): string {
  const secret = process.env.RGP_SIGNING_SECRET || 'uptimerelay-midc-demo-secret'
  return createHmac('sha256', secret).update(rgpNumber).digest('hex').slice(0, 12)
}

export const rgpRouter = Router()

/** POST /api/swaps/:id/rgp — Generate GST-style QR Returnable Gate Pass */
rgpRouter.post('/swaps/:id/rgp', async (req: Request, res: Response) => {
  const swapId = String(req.params.id)
  const swap = swapStore.get(swapId)
  if (!swap) {
    res.status(404).json({ error: `Swap not found: ${swapId}` })
    return
  }

  const fromUnit = SEED_UNITS.find((u) => u.id === swap.lenderUnitId)
  const toUnit = SEED_UNITS.find((u) => u.id === swap.borrowerUnitId)
  const rgpNumber = `RGP-NGP-2026-${Math.floor(1000 + Math.random() * 9000)}`
  const signatureToken = signRgpToken(rgpNumber)

  const gatePass: GatePass = {
    id: `rgp_${randomUUID().slice(0, 8)}`,
    swapId: swap.id,
    rgpNumber,
    fromUnitId: swap.lenderUnitId,
    fromUnitName: fromUnit?.name ?? swap.lenderUnitId,
    fromGstin: fromUnit?.gstin ?? '27AABCN1234F1Z5',
    toUnitId: swap.borrowerUnitId,
    toUnitName: toUnit?.name ?? swap.borrowerUnitId,
    toGstin: toUnit?.gstin ?? '27AAACV5678K1Z2',
    sku: swap.sku,
    partName: swap.sku,
    quantity: 1,
    qrPayload: `uptimerelay://rgp/${rgpNumber}?sig=${signatureToken}`,
    signatureToken,
    status: 'ACTIVE',
    issuedAt: new Date().toISOString(),
    verifiedAt: null,
  }

  gatePassStore.set(signatureToken, gatePass)

  if (process.env.DATABASE_URL) {
    await db.insert(gatePassesTable).values({
      ...gatePass,
      issuedAt: new Date(gatePass.issuedAt),
      verifiedAt: null,
    })
  }

  await publishToCrisis(swap.crisisId, {
    event: RealtimeEvents.GATE_PASS_ISSUED,
    gatePass,
  })
  await publishToUnit(swap.lenderUnitId, {
    event: RealtimeEvents.GATE_PASS_ISSUED,
    gatePass,
  })

  res.status(201).json({ gatePass })
})

/** GET /api/rgp/verify/:token — Gate Security verification endpoint */
rgpRouter.get('/rgp/verify/:token', async (req: Request, res: Response) => {
  const token = String(req.params.token)
  const gatePass = gatePassStore.get(token)
  if (!gatePass) {
    res.status(404).json({ verified: false, message: 'Invalid or unknown RGP token' })
    return
  }

  const verifiedAt = new Date().toISOString()
  const updated: GatePass = {
    ...gatePass,
    status: 'VERIFIED_EXIT',
    verifiedAt,
  }
  gatePassStore.set(token, updated)

  if (process.env.DATABASE_URL) {
    await db
      .update(gatePassesTable)
      .set({
        status: updated.status,
        verifiedAt: new Date(verifiedAt),
      })
      .where(eq(gatePassesTable.id, updated.id))
  }

  const swap = swapStore.get(updated.swapId)
  if (swap) {
    await publishToCrisis(swap.crisisId, {
      event: RealtimeEvents.GATE_PASS_VERIFIED,
      rgpNumber: updated.rgpNumber,
      swapId: updated.swapId,
      verifiedAt,
    })
  }

  res.status(200).json({
    verified: true,
    message: 'Verified — Cleared for MIDC Exit',
    gatePass: updated,
  })
})
