import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NODE_ENV ??= 'test'
  process.env.APP_URL ??= 'http://localhost:4000'
  process.env.SUPABASE_URL ??= 'https://test-project.supabase.co'
  process.env.SUPABASE_PUBLISHABLE_KEY ??= 'sb_publishable_test_key'
})

import { SwapStatus, type GatePass } from '../../contract/types.ts'
import { app } from '../app.ts'
import { gatePassStore } from '../routes/rgp.ts'
import { generateClusterPoolRecommendations } from './clusterForecast.ts'
import { searchCrisisRescueOptions } from './crisisSearch.ts'
import { SEED_CLUSTER_POOLS, SEED_GHOST_INVENTORY, SEED_UNITS } from './db/seedData.ts'
import { rankPingTargets } from './pingScoring.ts'
import { approveEquivalentSuggestion, suggestEquivalentForSwap } from './skuEquivalentsAi.ts'
import { createSwapRecord, transitionSwapState } from './swapStateMachine.ts'
import { indexGhostInventoryVectors } from './vectorIndexing.ts'

describe('UptimeRelay AI Features', () => {
  const originalEnv = { ...process.env }

  beforeEach(() => {
    delete process.env.DATABASE_URL
    process.env.CLOUDFLARE_ACCOUNT_ID = 'test-account'
    process.env.CLOUDFLARE_API_TOKEN = 'test-token'
    process.env.CLOUDFLARE_VECTORIZE_INDEX = 'test-index'
  })

  afterEach(() => {
    process.env = { ...originalEnv }
    vi.restoreAllMocks()
  })

  it('1. auto-indexes ghost_inventory items into Cloudflare Vectorize', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url)
      if (u.includes('@cf/baai/bge-m3')) {
        return new Response(JSON.stringify({ result: { data: [[0.1, 0.2, 0.3]] } }), {
          status: 200,
        })
      }
      if (u.includes('/vectorize/v2/indexes/')) {
        return new Response(JSON.stringify({ success: true }), { status: 200 })
      }
      return new Response('not found', { status: 404 })
    })

    const count = await indexGhostInventoryVectors([SEED_GHOST_INVENTORY[0]!])
    expect(count).toBe(1)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('2. identifies broken part from photo and runs crisis search', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          result: {
            response: JSON.stringify({
              extractedSku: 'SKF-6205-2RS',
              partName: 'Deep Groove Ball Bearing 6205-2RS',
              brand: 'SKF',
              category: 'BEARING',
              specs: { boreMm: 25, odMm: 52 },
              confidence: 0.94,
            }),
          },
        }),
        { status: 200 }
      )
    )

    const result = await searchCrisisRescueOptions({
      requestingUnitId: SEED_UNITS[0]!.id,
      imageBase64: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      hourlyDowntimeCostInr: 15000,
    })

    expect(result.aiExtraction?.extractedSku).toBe('SKF-6205-2RS')
    expect(result.crisis.requestedSku).toBe('SKF-6205-2RS')
    expect(result.options.length).toBeGreaterThan(0)
  })

  it('3. suggests and approves sku_equivalents from a completed swap', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          result: {
            response: JSON.stringify({
              primarySku: 'CUSTOM-BEARING-999',
              equivalentSku: 'SKF-6205-2RS',
              primaryBrand: 'OEM',
              equivalentBrand: 'SKF',
              category: 'BEARING',
              specs: { boreMm: 25 },
              compatibilityScore: 0.93,
              notes: 'Verified drop-in replacement',
            }),
          },
        }),
        { status: 200 }
      )
    )

    const swap = createSwapRecord({
      crisisId: 'crs_test_1',
      pingId: 'png_test_1',
      borrowerUnitId: SEED_UNITS[0]!.id,
      lenderUnitId: SEED_UNITS[1]!.id,
      sku: 'SKF-6205-2RS',
      tier: 2,
      partMrpInr: 1200,
    })

    const suggestion = await suggestEquivalentForSwap(swap.id)
    expect(suggestion.status).toBe('PENDING')
    expect(suggestion.equivalentSku).toBe('SKF-6205-2RS')

    const { suggestion: approved, equivalent } = await approveEquivalentSuggestion(suggestion.id)
    expect(approved.status).toBe('APPROVED')
    expect(equivalent.primarySku).toBe('CUSTOM-BEARING-999')
  })

  it('4. generates predictive cluster pool recommendations for a zone', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          result: {
            response: JSON.stringify([
              { sku: 'SKF-6205-2RS', rationale: 'High bearing failure rate in Hingna' },
            ]),
          },
        }),
        { status: 200 }
      )
    )

    const recs = await generateClusterPoolRecommendations({
      zone: 'HINGNA_MIDC',
      existingPools: SEED_CLUSTER_POOLS.filter((p) => p.zone === 'HINGNA_MIDC'),
      allUnits: SEED_UNITS,
    })

    expect(recs.length).toBeGreaterThan(0)
    expect(recs[0]!.recommendedQty).toBeGreaterThanOrEqual(2)
  })

  it('5. ranks ping targets by trust score, historical acceptance, and shift', async () => {
    const unitA = SEED_UNITS[0]!
    const unitB = SEED_UNITS[1]!
    const ranked = await rankPingTargets({
      targetUnitIds: [unitA.id, unitB.id],
      requestingUnitId: unitA.id,
      recentPings: [
        {
          id: 'p1',
          crisisId: 'c1',
          targetUnitId: unitB.id,
          sku: 'SKF-6205-2RS',
          tier: 1,
          bountyInr: 300,
          status: 'CONFIRMED',
          verificationPhotoUrl: null,
          respondedAt: new Date().toISOString(),
          expiresAt: new Date().toISOString(),
          createdAt: new Date().toISOString(),
        },
        {
          id: 'p2',
          crisisId: 'c1',
          targetUnitId: unitA.id,
          sku: 'SKF-6205-2RS',
          tier: 1,
          bountyInr: 300,
          status: 'DECLINED',
          verificationPhotoUrl: null,
          respondedAt: new Date().toISOString(),
          expiresAt: new Date().toISOString(),
          createdAt: new Date().toISOString(),
        },
      ],
    })

    expect(ranked).toHaveLength(2)
    expect(ranked[0]!.unitId).toBe(unitB.id)
    expect(ranked[0]!.acceptanceScore).toBeGreaterThan(ranked[1]!.acceptanceScore)
  })

  it('6. verifies RGP return condition via vision AI and completes swap', async () => {
    const realFetch = globalThis.fetch
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const u = String(input)
      if (u.includes('api.cloudflare.com')) {
        return new Response(
          JSON.stringify({
            result: {
              response: JSON.stringify({
                matchedSku: true,
                quantityMatched: true,
                conditionOk: true,
                confidence: 0.96,
                discrepancies: [],
                reasoning: 'Sealed SKF-6205-2RS box matches RGP quantity 1.',
              }),
            },
          }),
          { status: 200 }
        )
      }
      return realFetch(input, init)
    })

    const swap = createSwapRecord({
      crisisId: 'crs_rgp_1',
      pingId: 'png_rgp_1',
      borrowerUnitId: SEED_UNITS[0]!.id,
      lenderUnitId: SEED_UNITS[1]!.id,
      sku: 'SKF-6205-2RS',
      tier: 1,
      partMrpInr: 1200,
    })
    transitionSwapState(swap.id, SwapStatus.ESCROW_LOCKED)
    transitionSwapState(swap.id, SwapStatus.RGP_ISSUED)

    const token = 'sig_test_123'
    const gatePass: GatePass = {
      id: 'rgp_test_1',
      swapId: swap.id,
      rgpNumber: 'RGP-NGP-2026-9999',
      fromUnitId: swap.lenderUnitId,
      fromUnitName: 'Lender Unit',
      fromGstin: '27AABCN1234F1Z5',
      toUnitId: swap.borrowerUnitId,
      toUnitName: 'Borrower Unit',
      toGstin: '27AAACV5678K1Z2',
      sku: swap.sku,
      partName: swap.sku,
      quantity: 1,
      qrPayload: `uptimerelay://rgp/RGP-NGP-2026-9999?sig=${token}`,
      signatureToken: token,
      status: 'ACTIVE',
      issuedAt: new Date().toISOString(),
      verifiedAt: null,
    }
    gatePassStore.set(token, gatePass)

    const server = http.createServer(app)
    await new Promise<void>((resolve) => server.listen(0, resolve))
    const { port } = server.address() as AddressInfo

    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/rgp/verify-return/${token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64: 'data:image/jpeg;base64,/9j/4AAQ' }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as { verified: boolean; swap: { status: string } }
      expect(body.verified).toBe(true)
      expect(body.swap.status).toBe('COMPLETED')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
