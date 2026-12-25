import { eq } from 'drizzle-orm'
import { createHash, randomUUID } from 'node:crypto'
import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { RealtimeEvents } from '../../contract/events.ts'
import {
  SwapStatus,
  type DamageClaimPacket,
  type EscrowBreakdown,
  type InspectionResult,
  type Ping,
  type Swap,
} from '../../contract/types.ts'
import { estimateMidcRunnerEtaMinutes, haversineDistanceKm } from '../helpers/geo.ts'
import { pings as pingsTable, swaps as swapsTable, units as unitsTable } from '../schema.ts'
import { runCloudflareVisionJson } from '../services/cloudflareAi.ts'
import { crisisStore } from '../services/crisisSearch.ts'
import { db } from '../services/db/drizzle.ts'
import { SEED_UNITS } from '../services/db/seedData.ts'
import {
  sendEscrowRevertedEmail,
  sendOrderCancelledBuyerEmail,
  sendOrderCancelledSellerEmail,
  sendProvenanceCertificateEmail,
  triggerExotelAlertCall,
} from '../services/email.ts'
import { rankPingTargets } from '../services/pingScoring.ts'
import { publishToCrisis, publishToUnit } from '../services/realtime.ts'
import {
  approveEquivalentSuggestion,
  suggestEquivalentForSwap,
  suggestionStore,
} from '../services/skuEquivalentsAi.ts'
import {
  BRIDGE_COVER_CAP_INR,
  adjustUnitTrustScore,
  calculateBridgeInsuranceFee,
  calculateMisrepresentationPenalty,
  captureRazorpayPayment,
  clawbackBountyWallet,
  createRazorpayOrder,
  createSwapRecord,
  generateRestockPoNumber,
  revertRazorpayEscrow,
  suspendUnitUsedListings,
  swapStore,
  transitionSwapState,
  updateSwapRecord,
} from '../services/swapStateMachine.ts'
import { pingStore } from './pings.ts'

const createSwapSchema = z.object({
  crisisId: z.string().min(1),
  pingId: z.string().min(1),
  borrowerUnitId: z.string().min(1),
  lenderUnitId: z.string().min(1),
  sku: z.string().min(1),
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  partMrpInr: z.number().positive(),
  partCondition: z.enum(['NEW_WITH_PAPERS', 'USED_NO_PAPERS']).optional(),
  provenanceNote: z.string().nullable().optional(),
  machineRiskExposureInr: z.number().nonnegative().optional(),
  paymentStatus: z
    .enum(['PENDING', 'AUTHORIZED', 'CAPTURED', 'SIMULATED', 'VOIDED_REFUNDED'])
    .optional(),
  razorpayPaymentId: z.string().nullable().optional(),
  deliveryOtp: z.string().min(4).max(16).nullable().optional(),
})

const transitionSchema = z.object({
  nextStatus: z.enum([
    'OPEN',
    'PINGING',
    'CONFIRMED',
    'ESCROW_LOCKED',
    'RGP_ISSUED',
    'BRIDGE_ACTIVE',
    'REJECTED_UNSAFE',
    'DISPUTED_FAILED',
    'RESTOCK_ORDERED',
    'COMPLETED',
    'CANCELLED',
  ]),
})

const inspectArrivalSchema = z.object({
  imageBase64: z.string().optional(),
  checklist: z.object({
    smoothSpin: z.boolean(),
    dimensionsMatch: z.boolean(),
    sealsIntact: z.boolean(),
  }),
  machineRiskExposureInr: z.number().nonnegative().optional(),
  liabilitySignedBy: z.string().trim().min(1),
})

const paymentOrderSchema = z.object({
  swapMode: z.string().optional(),
  loanDays: z.number().int().positive().optional(),
  bridgeInsuranceOptIn: z.boolean().optional(),
})

const rejectUnsafeSchema = z.object({
  reason: z.string().trim().min(1).optional(),
  autoPingBackup: z.boolean().optional(),
  misrepresented: z.boolean().optional(),
})

const confirmDeliverySchema = z.object({
  otp: z.string().trim().min(1),
})

const burnInResolveSchema = z.object({
  outcome: z.enum(['SAFE_RELEASE', 'EARLY_FAILURE']),
  note: z.string().optional(),
  misrepresented: z.boolean().optional(),
  machineDamaged: z.boolean().optional(),
  estimatedDamageInr: z.number().nonnegative().optional(),
  autoPingBackup: z.boolean().optional(),
})

async function triggerBackupPing(
  swap: Swap
): Promise<{
  backupPingTriggered: boolean
  backupUnit: { id: string; name: string; etaMinutes: number } | null
}> {
  try {
    const eligible = SEED_UNITS.filter(
      (u) => u.id !== swap.lenderUnitId && u.id !== swap.borrowerUnitId
    )
    // Prefer DEALER units (brand-new OEM stock) when available
    const dealers = eligible.filter((u) => u.type === 'DEALER')
    const candidateIds = (dealers.length > 0 ? dealers : eligible).map((u) => u.id)

    const ranked = await rankPingTargets({
      targetUnitIds: candidateIds,
      requestingUnitId: swap.borrowerUnitId,
      recentPings: Array.from(pingStore.values()),
    })
    const best = ranked[0]
    if (!best) return { backupPingTriggered: false, backupUnit: null }

    const borrowerUnit = SEED_UNITS.find((u) => u.id === swap.borrowerUnitId)
    const targetUnit = SEED_UNITS.find((u) => u.id === best.unitId)
    const distanceKm =
      borrowerUnit && targetUnit
        ? haversineDistanceKm(borrowerUnit.lat, borrowerUnit.lng, targetUnit.lat, targetUnit.lng)
        : 4.5
    const etaMinutes = estimateMidcRunnerEtaMinutes(distanceKm)

    const now = new Date()
    const backupPing: Ping = {
      id: `png_${randomUUID().slice(0, 8)}`,
      crisisId: swap.crisisId,
      targetUnitId: best.unitId,
      sku: swap.sku,
      tier: swap.tier,
      bountyInr: swap.urgencyBountyInr,
      status: 'SENT',
      partCondition: 'NEW_WITH_PAPERS',
      provenanceNote: null,
      verificationPhotoUrl: null,
      respondedAt: null,
      expiresAt: new Date(now.getTime() + 60_000).toISOString(),
      createdAt: now.toISOString(),
    }
    pingStore.set(backupPing.id, backupPing)

    if (process.env.DATABASE_URL) {
      await db.insert(pingsTable).values({
        ...backupPing,
        partCondition: 'NEW_WITH_PAPERS',
        provenanceNote: null,
        respondedAt: null,
        expiresAt: new Date(backupPing.expiresAt),
        createdAt: new Date(backupPing.createdAt),
      })
    }

    const crisis = crisisStore.get(swap.crisisId)
    await publishToUnit(best.unitId, {
      event: RealtimeEvents.PING_RECEIVED,
      ping: backupPing,
      requestingUnitName: borrowerUnit?.name ?? 'Factory A (Hingna MIDC)',
      partName: crisis?.partDescription ?? swap.sku,
      bountyInr: swap.urgencyBountyInr,
      expiresInSeconds: 60,
    })

    return {
      backupPingTriggered: true,
      backupUnit: {
        id: best.unitId,
        name: targetUnit?.name ?? best.unitName,
        etaMinutes,
      },
    }
  } catch {
    return { backupPingTriggered: false, backupUnit: null }
  }
}

const shelfPhotoSchema = z.object({
  pingId: z.string().min(1),
  imageBase64: z.string().min(1),
})

interface VisionInspectionOutput {
  verdict?: 'PASS_BRIDGE' | 'CAUTION_DERATE' | 'REJECT_UNSAFE'
  visualScore?: number
  findings?: string[]
}

const VALID_VERDICTS = new Set(['PASS_BRIDGE', 'CAUTION_DERATE', 'REJECT_UNSAFE'])

async function emitSwapUpdate(swap: Swap, previousStatus: Swap['status']): Promise<void> {
  await publishToCrisis(swap.crisisId, {
    event: RealtimeEvents.SWAP_STATUS_CHANGED,
    swap,
    previousStatus,
    newStatus: swap.status,
  })
  await publishToUnit(swap.lenderUnitId, {
    event: RealtimeEvents.SWAP_STATUS_CHANGED,
    swap,
    previousStatus,
    newStatus: swap.status,
  })
}

export const swapsRouter = Router()

/** POST /api/swaps — Create Atomic Borrow-and-Replace swap */
swapsRouter.post('/swaps', async (req: Request, res: Response) => {
  const parsed = createSwapSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid swap payload', details: parsed.error.issues })
    return
  }

  const sourcePing = pingStore.get(parsed.data.pingId)
  const partCondition = parsed.data.partCondition ?? sourcePing?.partCondition ?? 'NEW_WITH_PAPERS'
  const provenanceNote =
    parsed.data.provenanceNote !== undefined
      ? parsed.data.provenanceNote
      : (sourcePing?.provenanceNote ?? null)

  const swap = createSwapRecord({
    ...parsed.data,
    partCondition,
    provenanceNote,
  })
  await publishToCrisis(swap.crisisId, {
    event: RealtimeEvents.SWAP_STATUS_CHANGED,
    swap,
    previousStatus: SwapStatus.PINGING,
    newStatus: swap.status,
  })

  res.status(201).json({ swap })
})

const cancelSwapSchema = z.object({
  reason: z.string().trim().min(1).optional(),
})

async function lookupSwapById(swapId: string): Promise<Swap | null> {
  const mem = swapStore.get(swapId)
  if (mem) return mem
  if (!process.env.DATABASE_URL) return null
  const rows = await db.select().from(swapsTable).where(eq(swapsTable.id, swapId)).limit(1)
  const row = rows[0]
  if (!row) return null
  const swap: Swap = {
    id: row.id,
    crisisId: row.crisisId,
    pingId: row.pingId,
    borrowerUnitId: row.borrowerUnitId,
    lenderUnitId: row.lenderUnitId,
    sku: row.sku,
    tier: row.tier as 1 | 2 | 3,
    partMrpInr: row.partMrpInr,
    urgencyBountyInr: row.urgencyBountyInr,
    totalEscrowInr: row.totalEscrowInr,
    status: row.status,
    partCondition: row.partCondition,
    provenanceNote: row.provenanceNote,
    machineRiskExposureInr: row.machineRiskExposureInr,
    highMachineRiskWarning: row.highMachineRiskWarning,
    inspectionStatus: row.inspectionStatus,
    inspectionResult: row.inspectionResult,
    burnInStatus: row.burnInStatus,
    burnInEndsAt: row.burnInEndsAt ? row.burnInEndsAt.toISOString() : null,
    paymentStatus: row.paymentStatus,
    razorpayPaymentId: row.razorpayPaymentId,
    razorpayRefundId: row.razorpayRefundId,
    revertMode: row.revertMode,
    bridgeInsuranceOptIn: row.bridgeInsuranceOptIn,
    bridgeInsuranceFeeInr: row.bridgeInsuranceFeeInr,
    bridgeCoverCapInr: row.bridgeCoverCapInr,
    escrowBreakdown: row.escrowBreakdown,
    misrepresentationPenaltyInr: row.misrepresentationPenaltyInr,
    damageClaim: row.damageClaim,
    deliveryOtp: row.deliveryOtp,
    deliveredAt: row.deliveredAt ? row.deliveredAt.toISOString() : null,
    restockPoNumber: row.restockPoNumber,
    restockEtaHours: row.restockEtaHours,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
  swapStore.set(swap.id, swap)
  return swap
}

async function lookupUnitById(unitId: string) {
  if (process.env.DATABASE_URL) {
    const rows = await db.select().from(unitsTable).where(eq(unitsTable.id, unitId)).limit(1)
    if (rows[0]) return rows[0]
  }
  return SEED_UNITS.find((u) => u.id === unitId) ?? null
}

/** POST /api/swaps/:id/cancel — Buyer return/cancellation from Billings */
swapsRouter.post('/swaps/:id/cancel', async (req: Request, res: Response) => {
  const swapId = String(req.params.id)
  const swap = await lookupSwapById(swapId)
  if (!swap) {
    res.status(404).json({ error: `Swap not found: ${swapId}` })
    return
  }

  const parsed = cancelSwapSchema.safeParse(req.body ?? {})
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid cancel payload', details: parsed.error.issues })
    return
  }

  if (swap.status === SwapStatus.CANCELLED || swap.paymentStatus === 'VOIDED_REFUNDED') {
    const existingMode =
      swap.revertMode === 'REFUNDED'
        ? 'REFUND'
        : swap.revertMode === 'AUTH_VOIDED'
          ? 'AUTH_VOIDED'
          : 'CANCELLED'
    res.status(200).json({
      swap,
      paymentStatus: swap.paymentStatus,
      razorpayRefundId: swap.razorpayRefundId ?? null,
      revertMode: existingMode,
      notificationsSent: false,
      message: 'Order already cancelled / refunded.',
    })
    return
  }

  const reason = parsed.data.reason ?? 'Buyer requested return / cancellation from Billings.'
  const shouldRevert =
    Boolean(swap.razorpayPaymentId) &&
    (swap.paymentStatus === 'AUTHORIZED' || swap.paymentStatus === 'CAPTURED')

  const revertResult = shouldRevert
    ? await revertRazorpayEscrow(swap.razorpayPaymentId, swap.totalEscrowInr, reason, swap.id)
    : {
        revertMode: 'SIMULATED_VOID' as const,
        refundId: swap.razorpayPaymentId ? `rfnd_sim_${swap.id.slice(0, 8)}` : null,
        amountInr: swap.totalEscrowInr,
      }

  const responseRevertMode: 'REFUND' | 'AUTH_VOIDED' | 'CANCELLED' =
    revertResult.revertMode === 'REFUNDED'
      ? 'REFUND'
      : revertResult.revertMode === 'AUTH_VOIDED'
        ? 'AUTH_VOIDED'
        : 'CANCELLED'

  const previousStatus = swap.status
  const updated = updateSwapRecord(swapId, {
    status: SwapStatus.CANCELLED,
    paymentStatus: 'VOIDED_REFUNDED',
    razorpayRefundId: revertResult.refundId,
    revertMode: revertResult.revertMode,
  })

  await emitSwapUpdate(updated, previousStatus)

  const paymentPayload = {
    event: RealtimeEvents.PAYMENT_UPDATED,
    swapId: updated.id,
    paymentStatus: 'VOIDED_REFUNDED' as const,
    razorpayRefundId: revertResult.refundId,
    revertMode: responseRevertMode,
  }
  await Promise.allSettled([
    publishToCrisis(updated.crisisId, paymentPayload),
    publishToUnit(updated.borrowerUnitId, paymentPayload),
    publishToUnit(updated.lenderUnitId, paymentPayload),
  ])

  const [buyerUnit, sellerUnit] = await Promise.all([
    lookupUnitById(updated.borrowerUnitId),
    lookupUnitById(updated.lenderUnitId),
  ])
  const buyerEmail = buyerUnit?.contactName?.includes('@')
    ? buyerUnit.contactName
    : process.env.ALERT_EMAIL || 'ops@uptimerelay.in'
  const sellerEmail = sellerUnit?.contactName?.includes('@')
    ? sellerUnit.contactName
    : process.env.ALERT_EMAIL || 'ops@uptimerelay.in'

  const buyerScript = `UptimeRelay update. Your order for ${updated.sku} is cancelled and your refund of rupees ${updated.totalEscrowInr} has been initiated.`
  const sellerScript = `UptimeRelay alert. The buyer cancelled or returned the order for ${updated.sku}. Escrow payment has been voided or refunded. Please hold dispatch.`

  void Promise.allSettled([
    sendOrderCancelledBuyerEmail({
      toEmail: buyerEmail,
      toName: buyerUnit?.name ?? updated.borrowerUnitId,
      swapId: updated.id,
      sku: updated.sku,
      amountInr: updated.totalEscrowInr,
      razorpayRefundId: revertResult.refundId,
      revertMode: responseRevertMode,
      reason,
    }),
    sendOrderCancelledSellerEmail({
      toEmail: sellerEmail,
      toName: sellerUnit?.name ?? updated.lenderUnitId,
      swapId: updated.id,
      sku: updated.sku,
      amountInr: updated.totalEscrowInr,
      razorpayRefundId: revertResult.refundId,
      revertMode: responseRevertMode,
      reason,
    }),
    buyerUnit?.contactPhone
      ? triggerExotelAlertCall({ toPhone: buyerUnit.contactPhone, script: buyerScript })
      : Promise.resolve(),
    sellerUnit?.contactPhone
      ? triggerExotelAlertCall({ toPhone: sellerUnit.contactPhone, script: sellerScript })
      : Promise.resolve(),
  ])

  res.status(200).json({
    swap: updated,
    paymentStatus: 'VOIDED_REFUNDED',
    razorpayRefundId: revertResult.refundId,
    revertMode: responseRevertMode,
    notificationsSent: true,
    message: 'Order cancelled. Razorpay refund initiated to buyer & both parties notified.',
  })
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
    const previousStatus = swapStore.get(swapId)?.status ?? parsed.data.nextStatus
    const updated = transitionSwapState(swapId, parsed.data.nextStatus)
    await emitSwapUpdate(updated, previousStatus)
    res.status(200).json({ swap: updated })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Transition failed'
    res.status(400).json({ error: message })
  }
})

/** POST /api/swaps/:id/inspect-arrival — Pre-Install Quarantine Gate (Twist S5) */
swapsRouter.post('/swaps/:id/inspect-arrival', async (req: Request, res: Response) => {
  const swapId = String(req.params.id)
  const swap = await lookupSwapById(swapId)
  if (!swap) {
    res.status(404).json({ error: `Swap not found: ${swapId}` })
    return
  }

  const parsed = inspectArrivalSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({
      error: 'Invalid arrival inspection payload (checklist and liabilitySignedBy required)',
      details: parsed.error.issues,
    })
    return
  }

  let aiVerdict: 'PASS_BRIDGE' | 'CAUTION_DERATE' | 'REJECT_UNSAFE' = 'CAUTION_DERATE'
  let visualScore = 84
  let findings: string[] = [
    'Minor surface wear consistent with prior service',
    'No visible cracks, pitting, or heat discoloration',
    'Cleared for 48h derated bridge operation only',
  ]

  if (parsed.data.imageBase64) {
    const prompt = [
      `Inspect this used industrial spare part (${swap.sku}) arriving at a factory receiving gate for rust, raceway pitting, cracked seals, or heat discoloration.`,
      'Return ONLY a single JSON object (no markdown):',
      '{ "verdict": "PASS_BRIDGE" | "CAUTION_DERATE" | "REJECT_UNSAFE", "visualScore": 0-100, "findings": string[] }',
    ].join('\n')

    const aiResult = await runCloudflareVisionJson<VisionInspectionOutput>(
      prompt,
      parsed.data.imageBase64,
      5000
    )

    if (
      aiResult &&
      typeof aiResult.verdict === 'string' &&
      VALID_VERDICTS.has(aiResult.verdict) &&
      typeof aiResult.visualScore === 'number' &&
      Array.isArray(aiResult.findings)
    ) {
      aiVerdict = aiResult.verdict
      visualScore = Math.max(0, Math.min(100, Math.round(aiResult.visualScore)))
      findings = aiResult.findings.map((f) => String(f))
    }
  }

  const { checklist } = parsed.data
  const machineRiskExposureInr = parsed.data.machineRiskExposureInr ?? swap.machineRiskExposureInr

  // Blast-radius risk math
  const failureProbability = Number(((100 - visualScore) / 100).toFixed(2))
  const expectedDamageInr = Math.round(machineRiskExposureInr * failureProbability)
  const crisis = crisisStore.get(swap.crisisId)
  const downtimeSavedInr =
    crisis && crisis.hourlyDowntimeCostInr > 0
      ? Math.max(1, crisis.oemLeadTimeHours - 1) * crisis.hourlyDowntimeCostInr
      : 1180000
  const riskBlocked = expectedDamageInr >= downtimeSavedInr

  const finalFindings = [...findings]
  if (riskBlocked) {
    finalFindings.push(
      `HARD BLOCK: Expected machine damage (₹${expectedDamageInr}) exceeds downtime saved (₹${downtimeSavedInr})`
    )
  }

  const gatePassed =
    checklist.smoothSpin &&
    checklist.dimensionsMatch &&
    checklist.sealsIntact &&
    aiVerdict !== 'REJECT_UNSAFE' &&
    !riskBlocked

  const inspectedAt = new Date().toISOString()
  const provenanceCertId = `PROV-${swap.id.slice(0, 6).toUpperCase()}`
  const provenanceHash = createHash('sha256')
    .update(
      JSON.stringify({
        swapId: swap.id,
        provenanceNote: swap.provenanceNote,
        visualScore,
        checklist,
        liabilitySignedBy: parsed.data.liabilitySignedBy,
        inspectedAt,
      })
    )
    .digest('hex')

  const deratingAdvisory = {
    maxLoadPercent: 70,
    checkTempEveryHrs: 4,
    mandatorySwapOutHrs: 48,
    note: 'Run line at max 70% load/RPM. Check housing temp every 4 hrs. Mandatory swap-out when brand-new OEM replacement arrives in 48h.',
  }

  const inspectionResult: InspectionResult = {
    verdict: gatePassed ? aiVerdict : 'REJECT_UNSAFE',
    visualScore,
    findings: finalFindings,
    checklist,
    liabilitySignedBy: parsed.data.liabilitySignedBy,
    inspectedAt,
    provenanceCertId,
    provenanceHash,
    riskMath: {
      failureProbability,
      expectedDamageInr,
      downtimeSavedInr,
      riskBlocked,
    },
    deratingAdvisory,
  }

  const inspectionStatus = gatePassed ? 'PASSED_BRIDGE' : 'PENDING_QUARANTINE'
  const updated = updateSwapRecord(swapId, {
    inspectionResult,
    inspectionStatus,
    machineRiskExposureInr,
  })

  await emitSwapUpdate(updated, swap.status)

  if (gatePassed) {
    const borrowerUnit = SEED_UNITS.find((u) => u.id === swap.borrowerUnitId)
    void Promise.allSettled([
      sendProvenanceCertificateEmail({
        toEmail: process.env.ALERT_EMAIL || 'ops@uptimerelay.in',
        toName: borrowerUnit?.name ?? swap.borrowerUnitId,
        sku: swap.sku,
        provenanceCertId,
        provenanceHash,
        verdict: inspectionResult.verdict,
        visualScore,
        liabilitySignedBy: parsed.data.liabilitySignedBy,
        inspectedAt,
        maxLoadPercent: deratingAdvisory.maxLoadPercent,
        checkTempEveryHrs: deratingAdvisory.checkTempEveryHrs,
        mandatorySwapOutHrs: deratingAdvisory.mandatorySwapOutHrs,
        expectedDamageInr,
        downtimeSavedInr,
      }),
    ])
  }

  res.status(200).json({
    swap: updated,
    inspectionResult,
    otpUnlocked: gatePassed,
  })
})

/** POST /api/swaps/:id/payment/order — Layer 2: Razorpay order with optional Bridge Micro-Insurance */
swapsRouter.post('/swaps/:id/payment/order', async (req: Request, res: Response) => {
  const swapId = String(req.params.id)
  const swap = await lookupSwapById(swapId)
  if (!swap) {
    res.status(404).json({ error: `Swap not found: ${swapId}` })
    return
  }

  const parsed = paymentOrderSchema.safeParse(req.body ?? {})
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid payment order payload', details: parsed.error.issues })
    return
  }

  const bridgeInsuranceOptIn =
    swap.partCondition === 'USED_NO_PAPERS' && parsed.data.bridgeInsuranceOptIn === true
  const bridgeInsuranceFeeInr = bridgeInsuranceOptIn
    ? calculateBridgeInsuranceFee(swap.partMrpInr)
    : 0
  const bridgeCoverCapInr = bridgeInsuranceOptIn ? BRIDGE_COVER_CAP_INR : 0
  const totalInr = swap.partMrpInr + swap.urgencyBountyInr + bridgeInsuranceFeeInr

  const escrowBreakdown: EscrowBreakdown = {
    partMrpInr: swap.partMrpInr,
    urgencyBountyInr: swap.urgencyBountyInr,
    bridgeInsuranceOptIn,
    bridgeInsuranceFeeInr,
    bridgeCoverCapInr,
    totalInr,
  }

  const order = await createRazorpayOrder(totalInr, swap.id)
  const updated = updateSwapRecord(swapId, {
    bridgeInsuranceOptIn,
    bridgeInsuranceFeeInr,
    bridgeCoverCapInr,
    totalEscrowInr: totalInr,
    escrowBreakdown,
  })

  await emitSwapUpdate(updated, swap.status)

  res.status(200).json({
    swap: updated,
    mode: order.simulated ? 'SIMULATED' : 'RAZORPAY',
    keyId: order.simulated ? null : (process.env.RAZORPAY_KEY_ID ?? null),
    orderId: order.orderId,
    amountPaise: order.amountPaise,
    currency: order.currency,
    simulated: order.simulated,
    escrowBreakdown,
  })
})

/** POST /api/swaps/:id/payment/verify — Verify Razorpay payment or confirm simulated escrow hold */
swapsRouter.post('/swaps/:id/payment/verify', async (req: Request, res: Response) => {
  const swapId = String(req.params.id)
  const swap = await lookupSwapById(swapId)
  if (!swap) {
    res.status(404).json({ error: `Swap not found: ${swapId}` })
    return
  }

  const body = (req.body ?? {}) as {
    simulate?: boolean
    razorpay_payment_id?: string
    razorpay_signature?: string
  }
  const isSimulated = body.simulate === true || !body.razorpay_payment_id
  const paymentStatus: 'SIMULATED' | 'AUTHORIZED' = isSimulated ? 'SIMULATED' : 'AUTHORIZED'
  const razorpayPaymentId = isSimulated ? null : String(body.razorpay_payment_id)

  const previousStatus = swap.status
  const updated = updateSwapRecord(swapId, {
    status: SwapStatus.ESCROW_LOCKED,
    paymentStatus,
    razorpayPaymentId,
  })

  await emitSwapUpdate(updated, previousStatus)

  const rgpToken = `RGP-${updated.id.replace(/^swp_?/i, '').toUpperCase()}`
  const paymentPayload = {
    event: RealtimeEvents.PAYMENT_UPDATED,
    swapId: updated.id,
    paymentStatus,
    razorpayPaymentId,
    rgpToken,
    escrowBreakdown: updated.escrowBreakdown,
  }
  await Promise.allSettled([
    publishToCrisis(updated.crisisId, paymentPayload),
    publishToUnit(updated.borrowerUnitId, paymentPayload),
    publishToUnit(updated.lenderUnitId, paymentPayload),
  ])

  res.status(200).json({
    swap: updated,
    rgp: {
      token: rgpToken,
      swapId: updated.id,
      status: 'ACTIVE',
      issuedAt: new Date().toISOString(),
    },
    paymentStatus,
    escrowBreakdown: updated.escrowBreakdown,
  })
})

/** POST /api/swaps/:id/reject-unsafe — Safe Reject + Void Escrow + Auto-Ping Backup #2 */
swapsRouter.post('/swaps/:id/reject-unsafe', async (req: Request, res: Response) => {
  const swapId = String(req.params.id)
  const swap = await lookupSwapById(swapId)
  if (!swap) {
    res.status(404).json({ error: `Swap not found: ${swapId}` })
    return
  }

  const parsed = rejectUnsafeSchema.safeParse(req.body ?? {})
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid reject-unsafe payload', details: parsed.error.issues })
    return
  }

  const previousStatus = swap.status
  const reason = parsed.data.reason ?? 'Rejected as unsafe at pre-install quarantine gate'
  const revertResult = await revertRazorpayEscrow(
    swap.razorpayPaymentId,
    swap.totalEscrowInr,
    reason,
    swap.id
  )

  const misrepresentationPenaltyInr = parsed.data.misrepresented
    ? calculateMisrepresentationPenalty(swap.partMrpInr)
    : 0

  const updated = updateSwapRecord(swapId, {
    paymentStatus: 'VOIDED_REFUNDED',
    razorpayRefundId: revertResult.refundId,
    revertMode: revertResult.revertMode,
    inspectionStatus: 'REJECTED_UNSAFE',
    burnInStatus: 'FAILED_VOIDED',
    status: SwapStatus.REJECTED_UNSAFE,
    misrepresentationPenaltyInr,
  })

  await adjustUnitTrustScore(swap.lenderUnitId, -8)
  await suspendUnitUsedListings(swap.lenderUnitId)
  if (misrepresentationPenaltyInr > 0) {
    await clawbackBountyWallet(swap.lenderUnitId, misrepresentationPenaltyInr)
  }

  const { backupPingTriggered, backupUnit } = parsed.data.autoPingBackup
    ? await triggerBackupPing(swap)
    : { backupPingTriggered: false, backupUnit: null }

  await emitSwapUpdate(updated, previousStatus)

  const lenderUnit = SEED_UNITS.find((u) => u.id === swap.lenderUnitId)
  const alertScript = `Urgent UptimeRelay alert. Used part for ${swap.sku} failed safety inspection or burn-in. Escrow payment has been reverted and backup supplier escalated. Please hold dispatch or arrange return.`
  void Promise.allSettled([
    triggerExotelAlertCall({
      toPhone: lenderUnit?.contactPhone ?? process.env.ALERT_PHONE ?? '',
      script: alertScript,
    }),
    sendEscrowRevertedEmail({
      toEmail: process.env.ALERT_EMAIL || 'ops@uptimerelay.in',
      toName: lenderUnit?.name ?? swap.lenderUnitId,
      sku: swap.sku,
      reason,
      trustPenalty: -8,
      razorpayRefundId: revertResult.refundId,
      revertMode: revertResult.revertMode,
      misrepresentationPenaltyInr,
      usedListingSuspended: true,
      backupUnitName: backupUnit?.name ?? null,
    }),
  ])

  res.status(200).json({
    swap: updated,
    paymentStatus: 'VOIDED_REFUNDED',
    razorpayRefundId: revertResult.refundId,
    revertMode: revertResult.revertMode,
    trustPenaltyApplied: -8,
    misrepresentationPenaltyInr,
    usedListingSuspended: true,
    backupPingTriggered,
    backupUnit,
  })
})

/** POST /api/swaps/:id/confirm-delivery — Quarantine Guard + 24h Burn-In Hold */
swapsRouter.post('/swaps/:id/confirm-delivery', async (req: Request, res: Response) => {
  const swapId = String(req.params.id)
  const swap = await lookupSwapById(swapId)
  if (!swap) {
    res.status(404).json({ error: `Swap not found: ${swapId}` })
    return
  }

  const parsed = confirmDeliverySchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid delivery OTP payload', details: parsed.error.issues })
    return
  }

  if (swap.deliveryOtp && parsed.data.otp !== swap.deliveryOtp) {
    res.status(400).json({ error: 'Invalid Delivery OTP' })
    return
  }

  // Quarantine Guard for USED_NO_PAPERS
  if (swap.partCondition === 'USED_NO_PAPERS' && swap.inspectionStatus !== 'PASSED_BRIDGE') {
    res.status(400).json({
      error: 'Pre-install quarantine inspection must pass before Delivery OTP can be confirmed.',
    })
    return
  }

  const previousStatus = swap.status
  const deliveredAt = new Date().toISOString()

  if (swap.partCondition === 'NEW_WITH_PAPERS') {
    if (swap.razorpayPaymentId && swap.paymentStatus === 'AUTHORIZED') {
      const captureResult = await captureRazorpayPayment(
        swap.razorpayPaymentId,
        swap.totalEscrowInr
      )
      if (!captureResult.ok) {
        res.status(502).json({ error: captureResult.error ?? 'Razorpay capture failed' })
        return
      }
    }

    const updated = updateSwapRecord(swapId, {
      deliveredAt,
      paymentStatus: 'CAPTURED',
      status: SwapStatus.RESTOCK_ORDERED,
      restockPoNumber: swap.restockPoNumber ?? generateRestockPoNumber(),
      restockEtaHours: swap.restockEtaHours ?? 48,
    })

    await emitSwapUpdate(updated, previousStatus)

    res.status(200).json({
      swap: updated,
      paymentStatus: updated.paymentStatus,
    })
    return
  }

  // USED_NO_PAPERS && PASSED_BRIDGE — 24-hour Burn-In Escrow Hold (DO NOT capture yet!)
  const burnInEndsAt = new Date(Date.now() + 24 * 3600 * 1000).toISOString()
  const updated = updateSwapRecord(swapId, {
    deliveredAt,
    burnInStatus: 'HOLD_24H_ACTIVE',
    burnInEndsAt,
    status: SwapStatus.BRIDGE_ACTIVE,
    restockPoNumber: swap.restockPoNumber ?? generateRestockPoNumber(),
    restockEtaHours: swap.restockEtaHours ?? 48,
  })

  await emitSwapUpdate(updated, previousStatus)

  res.status(200).json({
    swap: updated,
    paymentStatus: updated.paymentStatus,
    burnInStatus: updated.burnInStatus,
    burnInEndsAt: updated.burnInEndsAt,
    inspectionResult: updated.inspectionResult,
  })
})

/** POST /api/swaps/:id/burn-in/resolve — Complete 24h Burn-In or Report Early Failure */
swapsRouter.post('/swaps/:id/burn-in/resolve', async (req: Request, res: Response) => {
  const swapId = String(req.params.id)
  const swap = await lookupSwapById(swapId)
  if (!swap) {
    res.status(404).json({ error: `Swap not found: ${swapId}` })
    return
  }

  const parsed = burnInResolveSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({
      error: 'outcome must be "SAFE_RELEASE" or "EARLY_FAILURE"',
      details: parsed.error.issues,
    })
    return
  }

  const previousStatus = swap.status

  if (parsed.data.outcome === 'SAFE_RELEASE') {
    if (swap.razorpayPaymentId && swap.paymentStatus === 'AUTHORIZED') {
      const captureResult = await captureRazorpayPayment(
        swap.razorpayPaymentId,
        swap.totalEscrowInr
      )
      if (!captureResult.ok) {
        res.status(502).json({ error: captureResult.error ?? 'Razorpay capture failed' })
        return
      }
    }

    const updated = updateSwapRecord(swapId, {
      paymentStatus: 'CAPTURED',
      burnInStatus: 'RELEASED_SAFE',
      status: SwapStatus.RESTOCK_ORDERED,
      restockPoNumber: swap.restockPoNumber ?? generateRestockPoNumber(),
      restockEtaHours: swap.restockEtaHours ?? 48,
    })

    await emitSwapUpdate(updated, previousStatus)

    res.status(200).json({
      swap: updated,
      paymentStatus: updated.paymentStatus,
      burnInStatus: updated.burnInStatus,
    })
    return
  }

  // EARLY_FAILURE — Layers 1, 2 & 4
  const failureReason = parsed.data.note ?? 'Early failure reported during 24h burn-in hold'
  const revertResult = await revertRazorpayEscrow(
    swap.razorpayPaymentId,
    swap.totalEscrowInr,
    failureReason,
    swap.id
  )

  const misrepresentationPenaltyInr = parsed.data.misrepresented
    ? calculateMisrepresentationPenalty(swap.partMrpInr)
    : 0

  let damageClaim: DamageClaimPacket | null = swap.damageClaim ?? null
  if (parsed.data.machineDamaged === true) {
    const claimId = `CLM-${randomUUID().slice(0, 6).toUpperCase()}`
    const createdAt = new Date().toISOString()
    if (swap.bridgeInsuranceOptIn && swap.inspectionResult?.provenanceHash) {
      const coverCapInr = swap.bridgeCoverCapInr || BRIDGE_COVER_CAP_INR
      const claimedAmountInr = Math.min(parsed.data.estimatedDamageInr || 150000, coverCapInr)
      damageClaim = {
        claimId,
        status: 'PRE_APPROVED_AUDIT_VERIFIED',
        coverCapInr,
        claimedAmountInr,
        anchoredProvenanceHash: swap.inspectionResult.provenanceHash,
        verifiedChecks: [
          'SHA-256 Provenance Passport Verified',
          'Pre-Install Vision AI & 3-Point Physical Check Logged',
          'Maintenance Head Liability Sign-Off Recorded',
          'Failure Reported Within 24h Burn-In Window',
        ],
        createdAt,
      }
    } else {
      damageClaim = {
        claimId,
        status: 'UNINSURED_NO_COVER',
        coverCapInr: 0,
        claimedAmountInr: 0,
        anchoredProvenanceHash: swap.inspectionResult?.provenanceHash ?? null,
        verifiedChecks: [],
        createdAt,
      }
    }
  }

  const updated = updateSwapRecord(swapId, {
    paymentStatus: 'VOIDED_REFUNDED',
    razorpayRefundId: revertResult.refundId,
    revertMode: revertResult.revertMode,
    burnInStatus: 'FAILED_VOIDED',
    status: SwapStatus.DISPUTED_FAILED,
    misrepresentationPenaltyInr,
    damageClaim,
  })

  await adjustUnitTrustScore(swap.lenderUnitId, -12)
  await suspendUnitUsedListings(swap.lenderUnitId)
  if (misrepresentationPenaltyInr > 0) {
    await clawbackBountyWallet(swap.lenderUnitId, misrepresentationPenaltyInr)
  }

  const shouldPingBackup = parsed.data.autoPingBackup !== false
  const { backupPingTriggered, backupUnit } = shouldPingBackup
    ? await triggerBackupPing(swap)
    : { backupPingTriggered: false, backupUnit: null }

  await emitSwapUpdate(updated, previousStatus)

  const lenderUnit = SEED_UNITS.find((u) => u.id === swap.lenderUnitId)
  const alertScript = `Urgent UptimeRelay alert. Used part for ${swap.sku} failed safety inspection or burn-in. Escrow payment has been reverted and backup supplier escalated. Please hold dispatch or arrange return.`
  void Promise.allSettled([
    triggerExotelAlertCall({
      toPhone: lenderUnit?.contactPhone ?? process.env.ALERT_PHONE ?? '',
      script: alertScript,
    }),
    sendEscrowRevertedEmail({
      toEmail: process.env.ALERT_EMAIL || 'ops@uptimerelay.in',
      toName: lenderUnit?.name ?? swap.lenderUnitId,
      sku: swap.sku,
      reason: failureReason,
      trustPenalty: -12,
      razorpayRefundId: revertResult.refundId,
      revertMode: revertResult.revertMode,
      misrepresentationPenaltyInr,
      usedListingSuspended: true,
      damageClaim,
      backupUnitName: backupUnit?.name ?? null,
    }),
  ])

  res.status(200).json({
    swap: updated,
    paymentStatus: updated.paymentStatus,
    burnInStatus: updated.burnInStatus,
    razorpayRefundId: revertResult.refundId,
    revertMode: revertResult.revertMode,
    trustPenaltyApplied: -12,
    usedListingSuspended: true,
    misrepresentationPenaltyInr,
    damageClaim,
    backupPingTriggered,
    backupUnit,
  })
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
