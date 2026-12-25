import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NODE_ENV ??= 'test'
  process.env.APP_URL ??= 'http://localhost:4000'
  process.env.SUPABASE_URL ??= 'https://test-project.supabase.co'
  process.env.SUPABASE_PUBLISHABLE_KEY ??= 'sb_publishable_test_key'
})

import type { InspectionResult, Ping, Swap } from '../../contract/types.ts'
import { app } from '../app.ts'
import { pingStore } from '../routes/pings.ts'
import { SEED_UNITS } from './db/seedData.ts'
import { resetUnitTrustScores, swapStore } from './swapStateMachine.ts'

describe('Round 2 Twist S5 — Pre-Install Quarantine, Bridge Mode & 24h Burn-In Hold', () => {
  let server: http.Server
  let baseUrl: string
  const originalEnv = { ...process.env }

  beforeAll(async () => {
    server = http.createServer(app)
    await new Promise<void>((resolve) => server.listen(0, resolve))
    const { port } = server.address() as AddressInfo
    baseUrl = `http://127.0.0.1:${port}`
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  beforeEach(async () => {
    delete process.env.DATABASE_URL
    delete process.env.CLOUDFLARE_ACCOUNT_ID
    delete process.env.CLOUDFLARE_API_TOKEN
    process.env.RAZORPAY_KEY_ID = 'rzp_test_key'
    process.env.RAZORPAY_KEY_SECRET = 'rzp_test_secret'
    pingStore.clear()
    swapStore.clear()
    await resetUnitTrustScores()
  })

  afterEach(() => {
    process.env = { ...originalEnv }
    vi.restoreAllMocks()
  })

  async function postJson<T>(path: string, body: unknown): Promise<{ status: number; data: T }> {
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = (await res.json()) as T
    return { status: res.status, data }
  }

  it('Path 1: USED_NO_PAPERS -> quarantine blocks OTP -> inspect passes -> burn-in hold -> SAFE_RELEASE captures', async () => {
    const borrower = SEED_UNITS[0]!
    const lender = SEED_UNITS[1]!
    const razorpayCaptureCalls: string[] = []

    const realFetch = globalThis.fetch
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.includes('api.razorpay.com/v1/payments/')) {
        razorpayCaptureCalls.push(url)
        return new Response(JSON.stringify({ id: 'pay_used_123', status: 'captured' }), {
          status: 200,
        })
      }
      return realFetch(input, init)
    })

    // 1. Broadcast ping
    const pingRes = await postJson<{ pings: Ping[] }>('/api/crisis/crs_s5_1/ping', {
      targetUnitIds: [lender.id],
      sku: 'SKF-6205-2RS',
      tier: 1,
      bountyInr: 450,
    })
    expect(pingRes.status).toBe(201)
    const pingId = pingRes.data.pings[0]!.id

    // 2. Lender responds USED_NO_PAPERS
    const respRes = await postJson<{ ping: Ping }>(`/api/pings/${pingId}/respond`, {
      unitId: lender.id,
      status: 'YES_IN_STOCK',
      partCondition: 'USED_NO_PAPERS',
      provenanceNote: 'Pulled from idle Line 2 press (~400 hrs), no OEM box/invoice',
    })
    expect(respRes.status).toBe(200)
    expect(respRes.data.ping.partCondition).toBe('USED_NO_PAPERS')
    expect(respRes.data.ping.provenanceNote).toContain('Line 2 press')

    // 3. Create swap from ping
    const swapRes = await postJson<{ swap: Swap }>('/api/swaps', {
      crisisId: 'crs_s5_1',
      pingId,
      borrowerUnitId: borrower.id,
      lenderUnitId: lender.id,
      sku: 'SKF-6205-2RS',
      tier: 1,
      partMrpInr: 1500,
      paymentStatus: 'AUTHORIZED',
      razorpayPaymentId: 'pay_used_123',
      deliveryOtp: '482910',
    })
    expect(swapRes.status).toBe(201)
    const swap = swapRes.data.swap
    expect(swap.partCondition).toBe('USED_NO_PAPERS')
    expect(swap.inspectionStatus).toBe('PENDING_QUARANTINE')
    expect(swap.highMachineRiskWarning).toBe(true)

    // 4. Confirm delivery BEFORE inspection must return 400
    const blockedRes = await postJson<{ error: string }>(`/api/swaps/${swap.id}/confirm-delivery`, {
      otp: '482910',
    })
    expect(blockedRes.status).toBe(400)
    expect(blockedRes.data.error).toContain('Pre-install quarantine inspection must pass')

    // 5. Run inspect-arrival (deterministic fallback without image)
    const inspectRes = await postJson<{
      swap: Swap
      inspectionResult: InspectionResult
      otpUnlocked: boolean
    }>(`/api/swaps/${swap.id}/inspect-arrival`, {
      checklist: {
        smoothSpin: true,
        dimensionsMatch: true,
        sealsIntact: true,
      },
      machineRiskExposureInr: 2500000,
      liabilitySignedBy: 'Rajesh Deshmukh (Maintenance Head)',
    })
    expect(inspectRes.status).toBe(200)
    expect(inspectRes.data.otpUnlocked).toBe(true)
    expect(inspectRes.data.swap.inspectionStatus).toBe('PASSED_BRIDGE')
    expect(inspectRes.data.inspectionResult.verdict).toBe('CAUTION_DERATE')
    expect(inspectRes.data.inspectionResult.visualScore).toBe(84)
    expect(inspectRes.data.inspectionResult.provenanceCertId).toBe(
      `PROV-${swap.id.slice(0, 6).toUpperCase()}`
    )
    expect(inspectRes.data.inspectionResult.deratingAdvisory.maxLoadPercent).toBe(70)
    expect(inspectRes.data.inspectionResult.provenanceHash).toMatch(/^[a-f0-9]{64}$/)
    expect(inspectRes.data.inspectionResult.riskMath).toEqual({
      failureProbability: 0.16,
      expectedDamageInr: 400000,
      downtimeSavedInr: 1180000,
      riskBlocked: false,
    })

    // 6. Confirm delivery AFTER inspection -> holds escrow, enters BRIDGE_ACTIVE
    const deliverRes = await postJson<{
      swap: Swap
      paymentStatus: string
      burnInStatus: string
      burnInEndsAt: string
    }>(`/api/swaps/${swap.id}/confirm-delivery`, {
      otp: '482910',
    })
    expect(deliverRes.status).toBe(200)
    expect(deliverRes.data.paymentStatus).toBe('AUTHORIZED')
    expect(deliverRes.data.burnInStatus).toBe('HOLD_24H_ACTIVE')
    expect(deliverRes.data.burnInEndsAt).toBeTruthy()
    expect(deliverRes.data.swap.status).toBe('BRIDGE_ACTIVE')
    expect(razorpayCaptureCalls).toHaveLength(0)

    // 7. Resolve burn-in SAFE_RELEASE -> captures Razorpay
    const resolveRes = await postJson<{
      swap: Swap
      paymentStatus: string
      burnInStatus: string
    }>(`/api/swaps/${swap.id}/burn-in/resolve`, {
      outcome: 'SAFE_RELEASE',
      note: 'Survived 24h derated run at 70% load with zero overheating',
    })
    expect(resolveRes.status).toBe(200)
    expect(resolveRes.data.paymentStatus).toBe('CAPTURED')
    expect(resolveRes.data.burnInStatus).toBe('RELEASED_SAFE')
    expect(resolveRes.data.swap.status).toBe('RESTOCK_ORDERED')
    expect(razorpayCaptureCalls).toHaveLength(1)
  })

  it('Path 2: USED_NO_PAPERS -> reject-unsafe voids escrow, deducts 8 trust, triggers backup ping, reset restores trust', async () => {
    const borrower = SEED_UNITS[0]!
    const lender = SEED_UNITS[1]!
    const initialTrust = lender.trustScore
    let refundEndpointCalled = false
    const realFetch = globalThis.fetch
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.includes('/refund')) {
        refundEndpointCalled = true
        return new Response(JSON.stringify({ id: 'rfnd_should_not_be_called' }), { status: 400 })
      }
      if (url.includes('api.razorpay.com/v1/payments/pay_reject_123')) {
        return new Response(JSON.stringify({ id: 'pay_reject_123', status: 'authorized' }), {
          status: 200,
        })
      }
      return realFetch(input, init)
    })

    const swapRes = await postJson<{ swap: Swap }>('/api/swaps', {
      crisisId: 'crs_s5_2',
      pingId: 'png_manual_2',
      borrowerUnitId: borrower.id,
      lenderUnitId: lender.id,
      sku: 'SKF-6205-2RS',
      tier: 1,
      partMrpInr: 1500,
      partCondition: 'USED_NO_PAPERS',
      paymentStatus: 'AUTHORIZED',
      razorpayPaymentId: 'pay_reject_123',
    })
    const swap = swapRes.data.swap

    const rejectRes = await postJson<{
      swap: Swap
      paymentStatus: string
      razorpayRefundId: string | null
      revertMode: string
      trustPenaltyApplied: number
      backupPingTriggered: boolean
      backupUnit: { id: string; name: string; etaMinutes: number } | null
    }>(`/api/swaps/${swap.id}/reject-unsafe`, {
      reason: 'Visible shaft play / pitting detected at receiving gate',
      autoPingBackup: true,
    })
    expect(rejectRes.status).toBe(200)
    expect(rejectRes.data.paymentStatus).toBe('VOIDED_REFUNDED')
    expect(rejectRes.data.revertMode).toBe('AUTH_VOIDED')
    expect(rejectRes.data.razorpayRefundId).toBeNull()
    expect(refundEndpointCalled).toBe(false)
    expect(rejectRes.data.trustPenaltyApplied).toBe(-8)
    expect(rejectRes.data.swap.inspectionStatus).toBe('REJECTED_UNSAFE')
    expect(rejectRes.data.swap.burnInStatus).toBe('FAILED_VOIDED')
    expect(rejectRes.data.swap.status).toBe('REJECTED_UNSAFE')
    expect(lender.trustScore).toBe(initialTrust - 8)
    expect(rejectRes.data.backupPingTriggered).toBe(true)
    expect(rejectRes.data.backupUnit?.id).not.toBe(lender.id)

    // Demo reset restores trustScore
    const resetRes = await postJson<{ reset: boolean }>('/api/demo/reset', {})
    expect(resetRes.status).toBe(200)
    expect(resetRes.data.reset).toBe(true)
    expect(lender.trustScore).toBe(initialTrust)
  })

  it('Path 3: NEW_WITH_PAPERS -> immediate capture on confirm-delivery (unbroken standard flow)', async () => {
    const borrower = SEED_UNITS[0]!
    const lender = SEED_UNITS[1]!
    const razorpayCaptureCalls: string[] = []

    const realFetch = globalThis.fetch
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.includes('api.razorpay.com/v1/payments/')) {
        razorpayCaptureCalls.push(url)
        return new Response(JSON.stringify({ id: 'pay_new_123', status: 'captured' }), {
          status: 200,
        })
      }
      return realFetch(input, init)
    })

    const swapRes = await postJson<{ swap: Swap }>('/api/swaps', {
      crisisId: 'crs_s5_3',
      pingId: 'png_manual_3',
      borrowerUnitId: borrower.id,
      lenderUnitId: lender.id,
      sku: 'SKF-6205-2RS',
      tier: 1,
      partMrpInr: 1500,
      paymentStatus: 'AUTHORIZED',
      razorpayPaymentId: 'pay_new_123',
      deliveryOtp: '123456',
    })
    const swap = swapRes.data.swap
    expect(swap.partCondition).toBe('NEW_WITH_PAPERS')
    expect(swap.inspectionStatus).toBe('NOT_REQUIRED')
    expect(swap.highMachineRiskWarning).toBe(false)

    const deliverRes = await postJson<{ swap: Swap; paymentStatus: string }>(
      `/api/swaps/${swap.id}/confirm-delivery`,
      { otp: '123456' }
    )
    expect(deliverRes.status).toBe(200)
    expect(deliverRes.data.paymentStatus).toBe('CAPTURED')
    expect(deliverRes.data.swap.status).toBe('RESTOCK_ORDERED')
    expect(razorpayCaptureCalls).toHaveLength(1)
  })

  it('Edge cases: failed checklist forces REJECT_UNSAFE; EARLY_FAILURE deducts 12 trust', async () => {
    const borrower = SEED_UNITS[0]!
    const lender = SEED_UNITS[2]!
    const initialTrust = lender.trustScore

    const swapRes = await postJson<{ swap: Swap }>('/api/swaps', {
      crisisId: 'crs_s5_4',
      pingId: 'png_manual_4',
      borrowerUnitId: borrower.id,
      lenderUnitId: lender.id,
      sku: 'SKF-6205-2RS',
      tier: 1,
      partMrpInr: 1500,
      partCondition: 'USED_NO_PAPERS',
      paymentStatus: 'AUTHORIZED',
    })
    const swap = swapRes.data.swap

    const failInspect = await postJson<{
      swap: Swap
      inspectionResult: InspectionResult
      otpUnlocked: boolean
    }>(`/api/swaps/${swap.id}/inspect-arrival`, {
      checklist: {
        smoothSpin: false,
        dimensionsMatch: true,
        sealsIntact: true,
      },
      liabilitySignedBy: 'Rajesh Deshmukh',
    })
    expect(failInspect.status).toBe(200)
    expect(failInspect.data.otpUnlocked).toBe(false)
    expect(failInspect.data.inspectionResult.verdict).toBe('REJECT_UNSAFE')
    expect(failInspect.data.swap.inspectionStatus).toBe('PENDING_QUARANTINE')

    const earlyFail = await postJson<{
      swap: Swap
      paymentStatus: string
      burnInStatus: string
    }>(`/api/swaps/${swap.id}/burn-in/resolve`, {
      outcome: 'EARLY_FAILURE',
      note: 'Bearing seized after 6 hours',
    })
    expect(earlyFail.status).toBe(200)
    expect(earlyFail.data.paymentStatus).toBe('VOIDED_REFUNDED')
    expect(earlyFail.data.burnInStatus).toBe('FAILED_VOIDED')
    expect(earlyFail.data.swap.status).toBe('DISPUTED_FAILED')
    expect(lender.trustScore).toBe(initialTrust - 12)
  })

  it('Upgrades: captured Razorpay triggers refund, riskBlocked hard-blocks inspection, and notifications fire non-blocking', async () => {
    const borrower = SEED_UNITS[0]!
    const lender = SEED_UNITS[1]!
    const calledUrls: string[] = []
    process.env.BREVO_API_KEY = 'test-brevo-key'
    process.env.EXOTEL_SID = 'test-sid'
    process.env.EXOTEL_API_KEY = 'test-key'
    process.env.EXOTEL_API_TOKEN = 'test-token'
    process.env.EXOTEL_CALLER_ID = '0801234567'
    process.env.EXOTEL_FLOW_URL = 'http://my.exotel.com/test-sid/exoml/start_voice/123456'

    const realFetch = globalThis.fetch
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.includes('api.razorpay.com/v1/payments/pay_cap_999/refund')) {
        calledUrls.push(url)
        return new Response(JSON.stringify({ id: 'rfnd_real_999' }), { status: 200 })
      }
      if (url.includes('api.razorpay.com/v1/payments/pay_cap_999')) {
        calledUrls.push(url)
        return new Response(JSON.stringify({ id: 'pay_cap_999', status: 'captured' }), {
          status: 200,
        })
      }
      if (url.includes('api.brevo.com') || url.includes('api.exotel.com')) {
        calledUrls.push(url)
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      return realFetch(input, init)
    })

    const swapRes = await postJson<{ swap: Swap }>('/api/swaps', {
      crisisId: 'crs_s5_5',
      pingId: 'png_manual_5',
      borrowerUnitId: borrower.id,
      lenderUnitId: lender.id,
      sku: 'SKF-6205-2RS',
      tier: 1,
      partMrpInr: 1500,
      partCondition: 'USED_NO_PAPERS',
      paymentStatus: 'CAPTURED',
      razorpayPaymentId: 'pay_cap_999',
    })
    const swap = swapRes.data.swap

    // Blast-radius risk math: 0.16 * 10,000,000 = 1,600,000 >= 1,180,000 -> HARD BLOCK
    const blockedInspect = await postJson<{
      swap: Swap
      inspectionResult: InspectionResult
      otpUnlocked: boolean
    }>(`/api/swaps/${swap.id}/inspect-arrival`, {
      checklist: { smoothSpin: true, dimensionsMatch: true, sealsIntact: true },
      machineRiskExposureInr: 10000000,
      liabilitySignedBy: 'Rajesh Deshmukh',
    })
    expect(blockedInspect.status).toBe(200)
    expect(blockedInspect.data.otpUnlocked).toBe(false)
    expect(blockedInspect.data.inspectionResult.verdict).toBe('REJECT_UNSAFE')
    expect(blockedInspect.data.inspectionResult.riskMath.riskBlocked).toBe(true)
    expect(blockedInspect.data.inspectionResult.riskMath.expectedDamageInr).toBe(1600000)
    expect(
      blockedInspect.data.inspectionResult.findings.some((f) => f.includes('HARD BLOCK:'))
    ).toBe(true)

    // EARLY_FAILURE on captured payment calls Razorpay /refund + Brevo + Exotel
    const failRes = await postJson<{
      paymentStatus: string
      burnInStatus: string
      razorpayRefundId: string | null
      revertMode: string
    }>(`/api/swaps/${swap.id}/burn-in/resolve`, {
      outcome: 'EARLY_FAILURE',
      note: 'Housing overheated during burn-in',
    })
    expect(failRes.status).toBe(200)
    expect(failRes.data.revertMode).toBe('REFUNDED')
    expect(failRes.data.razorpayRefundId).toBe('rfnd_real_999')
    expect(calledUrls.some((u) => u.includes('/refund'))).toBe(true)
    expect(calledUrls.some((u) => u.includes('api.brevo.com'))).toBe(true)
    expect(calledUrls.some((u) => u.includes('api.exotel.com'))).toBe(true)
  })

  it('4-Layer Stack: bridgeInsuranceOptIn, misrepresented clawback + suspension, damageClaim packet, and backup ping on EARLY_FAILURE', async () => {
    const borrower = SEED_UNITS[0]!
    const lender = SEED_UNITS[1]!
    const initialWallet = lender.bountyWalletBalanceInr ?? 5000

    const swapRes = await postJson<{ swap: Swap }>('/api/swaps', {
      crisisId: 'crs_s5_layers',
      pingId: 'png_manual_layers',
      borrowerUnitId: borrower.id,
      lenderUnitId: lender.id,
      sku: 'SKF-6205-2RS',
      tier: 1,
      partMrpInr: 600,
      partCondition: 'USED_NO_PAPERS',
      paymentStatus: 'AUTHORIZED',
    })
    const swap = swapRes.data.swap

    // Layer 2: Opt into Bridge Micro-Insurance on payment/order
    const orderRes = await postJson<{
      swap: Swap
      orderId: string
      amountPaise: number
      escrowBreakdown: {
        bridgeInsuranceOptIn: boolean
        bridgeInsuranceFeeInr: number
        bridgeCoverCapInr: number
        totalInr: number
      }
    }>(`/api/swaps/${swap.id}/payment/order`, {
      swapMode: 'BORROW_REPLACE',
      loanDays: 2,
      bridgeInsuranceOptIn: true,
    })
    expect(orderRes.status).toBe(200)
    expect(orderRes.data.escrowBreakdown.bridgeInsuranceOptIn).toBe(true)
    expect(orderRes.data.escrowBreakdown.bridgeInsuranceFeeInr).toBe(250) // min ₹250 for ₹600 part
    expect(orderRes.data.escrowBreakdown.bridgeCoverCapInr).toBe(300000)
    expect(orderRes.data.escrowBreakdown.totalInr).toBe(600 + swap.urgencyBountyInr + 250)
    expect(orderRes.data.amountPaise).toBe(orderRes.data.escrowBreakdown.totalInr * 100)

    // Pass pre-install inspection to get SHA-256 provenanceHash
    const inspectRes = await postJson<{
      inspectionResult: InspectionResult
      otpUnlocked: boolean
    }>(`/api/swaps/${swap.id}/inspect-arrival`, {
      checklist: { smoothSpin: true, dimensionsMatch: true, sealsIntact: true },
      machineRiskExposureInr: 2500000,
      liabilitySignedBy: 'Rajesh Deshmukh',
    })
    expect(inspectRes.status).toBe(200)
    expect(inspectRes.data.otpUnlocked).toBe(true)
    const provenanceHash = inspectRes.data.inspectionResult.provenanceHash

    // Layers 1, 2 & 4 on EARLY_FAILURE
    const failRes = await postJson<{
      paymentStatus: string
      burnInStatus: string
      trustPenaltyApplied: number
      usedListingSuspended: boolean
      misrepresentationPenaltyInr: number
      damageClaim: {
        claimId: string
        status: string
        coverCapInr: number
        claimedAmountInr: number
        anchoredProvenanceHash: string | null
        verifiedChecks: string[]
      } | null
      backupPingTriggered: boolean
      backupUnit: { id: string; name: string; etaMinutes: number } | null
    }>(`/api/swaps/${swap.id}/burn-in/resolve`, {
      outcome: 'EARLY_FAILURE',
      note: 'Bearing seized at hour 6 causing minor shaft scoring',
      misrepresented: true,
      machineDamaged: true,
      estimatedDamageInr: 185000,
      autoPingBackup: true,
    })
    expect(failRes.status).toBe(200)
    expect(failRes.data.paymentStatus).toBe('VOIDED_REFUNDED')
    expect(failRes.data.burnInStatus).toBe('FAILED_VOIDED')
    expect(failRes.data.trustPenaltyApplied).toBe(-12)
    expect(failRes.data.usedListingSuspended).toBe(true)
    expect(failRes.data.misrepresentationPenaltyInr).toBe(1700) // 2*600 + 500
    expect(lender.usedListingSuspended).toBe(true)
    expect(lender.bountyWalletBalanceInr).toBe(initialWallet - 1700)
    expect(failRes.data.damageClaim?.status).toBe('PRE_APPROVED_AUDIT_VERIFIED')
    expect(failRes.data.damageClaim?.coverCapInr).toBe(300000)
    expect(failRes.data.damageClaim?.claimedAmountInr).toBe(185000)
    expect(failRes.data.damageClaim?.anchoredProvenanceHash).toBe(provenanceHash)
    expect(failRes.data.damageClaim?.verifiedChecks).toHaveLength(4)
    expect(failRes.data.backupPingTriggered).toBe(true)
    expect(failRes.data.backupUnit?.id).not.toBe(lender.id)

    // Verify demo/reset restores usedListingSuspended & bountyWalletBalanceInr
    const resetRes = await postJson<{ reset: boolean }>('/api/demo/reset', {})
    expect(resetRes.status).toBe(200)
    expect(lender.usedListingSuspended).toBe(false)
    expect(lender.bountyWalletBalanceInr).toBe(5000)
  })

  it('POST /api/swaps/:id/cancel: refunds captured Razorpay, notifies buyer & seller, and is idempotent', async () => {
    const borrower = SEED_UNITS[0]!
    const lender = SEED_UNITS[1]!
    let brevoCalls = 0
    let exotelCalls = 0
    process.env.BREVO_API_KEY = 'test-brevo-key'
    process.env.EXOTEL_SID = 'test-sid'
    process.env.EXOTEL_API_KEY = 'test-key'
    process.env.EXOTEL_API_TOKEN = 'test-token'
    process.env.EXOTEL_CALLER_ID = '0801234567'
    process.env.EXOTEL_FLOW_URL = 'http://my.exotel.com/test-sid/exoml/start_voice/123456'

    const realFetch = globalThis.fetch
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.includes('api.razorpay.com/v1/payments/pay_cancel_1/refund')) {
        return new Response(JSON.stringify({ id: 'rfnd_cancel_1' }), { status: 200 })
      }
      if (url.includes('api.razorpay.com/v1/payments/pay_cancel_1')) {
        return new Response(JSON.stringify({ id: 'pay_cancel_1', status: 'captured' }), {
          status: 200,
        })
      }
      if (url.includes('api.brevo.com')) {
        brevoCalls += 1
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      if (url.includes('api.exotel.com')) {
        exotelCalls += 1
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      return realFetch(input, init)
    })

    const swapRes = await postJson<{ swap: Swap }>('/api/swaps', {
      crisisId: 'crs_cancel_1',
      pingId: 'png_cancel_1',
      borrowerUnitId: borrower.id,
      lenderUnitId: lender.id,
      sku: 'SKF-6205-2RS',
      tier: 1,
      partMrpInr: 1450,
      paymentStatus: 'CAPTURED',
      razorpayPaymentId: 'pay_cancel_1',
    })
    const swap = swapRes.data.swap

    const cancelRes = await postJson<{
      swap: Swap
      paymentStatus: string
      razorpayRefundId: string | null
      revertMode: string
      notificationsSent: boolean
      message: string
    }>(`/api/swaps/${swap.id}/cancel`, {
      reason: 'Buyer requested return / cancellation from Billings.',
    })
    expect(cancelRes.status).toBe(200)
    expect(cancelRes.data.swap.status).toBe('CANCELLED')
    expect(cancelRes.data.paymentStatus).toBe('VOIDED_REFUNDED')
    expect(cancelRes.data.razorpayRefundId).toBe('rfnd_cancel_1')
    expect(cancelRes.data.revertMode).toBe('REFUND')
    expect(cancelRes.data.notificationsSent).toBe(true)
    expect(brevoCalls).toBe(2)
    expect(exotelCalls).toBe(2)

    // Repeat cancel is idempotent and does not re-send notifications
    const repeatRes = await postJson<{
      paymentStatus: string
      notificationsSent: boolean
    }>(`/api/swaps/${swap.id}/cancel`, {})
    expect(repeatRes.status).toBe(200)
    expect(repeatRes.data.paymentStatus).toBe('VOIDED_REFUNDED')
    expect(repeatRes.data.notificationsSent).toBe(false)
    expect(brevoCalls).toBe(2)
  })
})
