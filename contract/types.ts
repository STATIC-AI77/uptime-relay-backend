/**
 * UptimeRelay — Shared Contract Types (Single Source of Truth)
 *
 * Shared between backend (uptime-relay-backend) and frontend.
 * All REST request/response payloads, domain models, and status enums live here.
 */

// ---------------------------------------------------------------------------
// Enums & Status Types
// ---------------------------------------------------------------------------

export const UnitType = {
  FACTORY: 'FACTORY',
  DEALER: 'DEALER',
  CNC_WORKSHOP: 'CNC_WORKSHOP',
  REWIND_SHOP: 'REWIND_SHOP',
} as const
export type UnitTypeValue = (typeof UnitType)[keyof typeof UnitType]

export const IndustrialZone = {
  HINGNA_MIDC: 'HINGNA_MIDC',
  BUTIBORI_MIDC: 'BUTIBORI_MIDC',
  MIHAN: 'MIHAN',
} as const
export type IndustrialZoneValue = (typeof IndustrialZone)[keyof typeof IndustrialZone]

export const PartCategory = {
  BEARING: 'BEARING',
  V_BELT: 'V_BELT',
  PROXIMITY_SENSOR: 'PROXIMITY_SENSOR',
  SOLENOID_VALVE: 'SOLENOID_VALVE',
  VFD_DRIVE: 'VFD_DRIVE',
  HYDRAULIC_VALVE: 'HYDRAULIC_VALVE',
  OTHER: 'OTHER',
} as const
export type PartCategoryValue = (typeof PartCategory)[keyof typeof PartCategory]

export const GhostSourceType = {
  HANDWRITTEN_REGISTER: 'HANDWRITTEN_REGISTER',
  TALLY_CSV: 'TALLY_CSV',
  GST_INVOICE_PDF: 'GST_INVOICE_PDF',
  MANUAL_SEED: 'MANUAL_SEED',
} as const
export type GhostSourceTypeValue = (typeof GhostSourceType)[keyof typeof GhostSourceType]

export const RescueTier = {
  TIER_1_EXACT: 1,
  TIER_2_EQUIVALENT: 2,
  TIER_3_FABRICATION: 3,
} as const
export type RescueTierValue = (typeof RescueTier)[keyof typeof RescueTier]

export const CrisisStatus = {
  OPEN: 'OPEN',
  PINGING: 'PINGING',
  RESOLVED: 'RESOLVED',
  CANCELLED: 'CANCELLED',
} as const
export type CrisisStatusValue = (typeof CrisisStatus)[keyof typeof CrisisStatus]

export const PingStatus = {
  SENT: 'SENT',
  CONFIRMED: 'CONFIRMED',
  DECLINED: 'DECLINED',
  EXPIRED: 'EXPIRED',
} as const
export type PingStatusValue = (typeof PingStatus)[keyof typeof PingStatus]

export const SwapStatus = {
  OPEN: 'OPEN',
  PINGING: 'PINGING',
  CONFIRMED: 'CONFIRMED',
  ESCROW_LOCKED: 'ESCROW_LOCKED',
  RGP_ISSUED: 'RGP_ISSUED',
  RESTOCK_ORDERED: 'RESTOCK_ORDERED',
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
} as const
export type SwapStatusValue = (typeof SwapStatus)[keyof typeof SwapStatus]

export const GatePassStatus = {
  ACTIVE: 'ACTIVE',
  VERIFIED_EXIT: 'VERIFIED_EXIT',
  EXPIRED: 'EXPIRED',
  REVOKED: 'REVOKED',
} as const
export type GatePassStatusValue = (typeof GatePassStatus)[keyof typeof GatePassStatus]

// ---------------------------------------------------------------------------
// Core Domain Models
// ---------------------------------------------------------------------------

export interface Unit {
  id: string
  name: string
  type: UnitTypeValue
  zone: IndustrialZoneValue
  address: string
  lat: number
  lng: number
  gstin: string
  contactName: string
  contactPhone: string
  trustScore: number // 0–100
  swapsCompleted: number
  createdAt: string
}

export interface GhostInventory {
  id: string
  unitId: string
  sku: string
  normalizedSku: string
  partName: string
  brand: string
  category: PartCategoryValue
  estimatedQtyMin: number
  estimatedQtyMax: number
  confidenceScore: number // 0.0–1.0 (e.g. 0.82 = 82% likely in stock)
  lastPurchasedAt: string | null
  sourceType: GhostSourceTypeValue
  rawSnippet: string | null
  unitPriceInr: number
  createdAt: string
}

export interface SkuEquivalent {
  id: string
  primarySku: string
  equivalentSku: string
  primaryBrand: string
  equivalentBrand: string
  category: PartCategoryValue
  specs: Record<string, string | number>
  compatibilityScore: number // 0.0–1.0
  notes: string | null
}

export interface CrisisRequest {
  id: string
  requestingUnitId: string
  requestedSku: string
  partDescription: string
  category: PartCategoryValue
  hourlyDowntimeCostInr: number
  oemLeadTimeHours: number
  status: CrisisStatusValue
  createdAt: string
  resolvedAt: string | null
}

export interface Ping {
  id: string
  crisisId: string
  targetUnitId: string
  sku: string
  tier: RescueTierValue
  bountyInr: number
  status: PingStatusValue
  verificationPhotoUrl: string | null
  respondedAt: string | null
  expiresAt: string
  createdAt: string
}

export interface Swap {
  id: string
  crisisId: string
  pingId: string
  borrowerUnitId: string
  lenderUnitId: string
  sku: string
  tier: RescueTierValue
  partMrpInr: number
  urgencyBountyInr: number // typically 15% of partMrpInr
  totalEscrowInr: number
  status: SwapStatusValue
  restockPoNumber: string | null
  restockEtaHours: number | null
  createdAt: string
  updatedAt: string
}

export interface GatePass {
  id: string
  swapId: string
  rgpNumber: string
  fromUnitId: string
  fromUnitName: string
  fromGstin: string
  toUnitId: string
  toUnitName: string
  toGstin: string
  sku: string
  partName: string
  quantity: number
  qrPayload: string
  signatureToken: string
  status: GatePassStatusValue
  issuedAt: string
  verifiedAt: string | null
}

export interface ClusterPool {
  id: string
  zone: IndustrialZoneValue
  sku: string
  partName: string
  category: PartCategoryValue
  affectedUnitsCount: number
  breakdownsLast90Days: number
  unitCostInr: number
  perUnitContributionInr: number
  anchorDealerUnitId: string
  anchorDealerName: string
  estimatedDispatchMinutes: number
  isActive: boolean
}

// ---------------------------------------------------------------------------
// REST API Request & Response Payloads
// ---------------------------------------------------------------------------

/** POST /api/crisis/search */
export interface CrisisSearchRequest {
  requestingUnitId: string
  querySku?: string
  imageBase64?: string
  partDescription?: string
  category?: PartCategoryValue
  hourlyDowntimeCostInr: number
  oemLeadTimeHours?: number
}

export interface CrisisImageExtraction {
  extractedSku: string
  partName: string
  brand: string | null
  category: PartCategoryValue
  specs: Record<string, string | number>
  confidence: number
}

export interface RescueOption {
  tier: RescueTierValue
  unit: Pick<Unit, 'id' | 'name' | 'type' | 'zone' | 'lat' | 'lng' | 'trustScore'>
  matchedSku: string
  partName: string
  brand: string
  distanceKm: number
  etaMinutes: number
  partCostInr: number
  bountyInr: number
  totalCrisisCostInr: number // (etaHours * hourlyDowntimeCostInr) + partCostInr + bountyInr
  oemWaitCostInr: number // (oemLeadTimeHours * hourlyDowntimeCostInr) + partCostInr
  savingsInr: number
  confidenceScore: number // 0.0–1.0
  equivalenceNote: string | null
}

export interface CrisisSearchResponse {
  crisis: CrisisRequest
  options: RescueOption[]
  aiExtraction?: CrisisImageExtraction | null
  summary: {
    exactMatches: number
    equivalentMatches: number
    fabricationMatches: number
    bestSavingsInr: number
  }
}

/** POST /api/crisis/:id/ping (also POST /api/pings/broadcast) */
export interface BroadcastPingRequest {
  crisisId: string
  targetUnitIds: string[]
  sku: string
  tier: RescueTierValue
  bountyInr: number
}

export interface RankedPingTarget {
  unitId: string
  unitName: string
  acceptanceScore: number // 0.0–1.0
  estimatedResponseMinutes: number
  trustScore: number
  reason: string
}

export interface BroadcastPingResponse {
  crisisId: string
  pings: Ping[]
  rankedTargets?: RankedPingTarget[]
  expiresInSeconds: number
}

/** POST /api/pings/:pingId/respond */
export interface RespondToPingRequest {
  unitId: string
  accepted: boolean
  verificationPhotoUrl?: string
  notes?: string
}

export interface RespondToPingResponse {
  ping: Ping
  swap: Swap | null
}

/** POST /api/swaps/:swapId/lock-escrow */
export interface LockEscrowResponse {
  swap: Swap
  gatePass: GatePass
}

/** GET /api/gate-passes/:rgpNumber/verify */
export interface VerifyGatePassResponse {
  verified: boolean
  gatePass: GatePass
  message: string
}

/** POST /api/ghost-inventory/ingest */
export interface GhostInventoryIngestRequest {
  unitId: string
  sourceType: GhostSourceTypeValue
  fileName?: string
  rawText?: string
  imageBase64?: string
}

export interface GhostInventoryIngestResponse {
  unitId: string
  sourceType: GhostSourceTypeValue
  extractedCount: number
  vectorizedCount?: number
  items: GhostInventory[]
}

/** GET /api/cluster/immunity */
export interface ClusterPoolRecommendation {
  zone: IndustrialZoneValue
  sku: string
  partName: string
  category: PartCategoryValue
  recommendedQty: number
  affectedUnitsCount: number
  predictedBreakdownsNext90Days: number
  estimatedUnitCostInr: number
  perUnitContributionInr: number
  anchorDealerUnitId: string
  anchorDealerName: string
  rationale: string
}

export interface ClusterImmunityResponse {
  zone: IndustrialZoneValue
  pools: ClusterPool[]
  recommendations?: ClusterPoolRecommendation[]
  leaderboard: Array<{
    unitId: string
    unitName: string
    type: UnitTypeValue
    trustScore: number
    swapsCompleted: number
  }>
}

/** POST /api/swaps/:id/suggest-equivalent */
export interface SkuEquivalentSuggestion {
  id: string
  swapId: string
  primarySku: string
  equivalentSku: string
  primaryBrand: string
  equivalentBrand: string
  category: PartCategoryValue
  specs: Record<string, string | number>
  compatibilityScore: number
  notes: string
  status: 'PENDING' | 'APPROVED' | 'REJECTED'
  createdAt: string
}

/** POST /api/rgp/verify-return/:token */
export interface VerifyRgpReturnRequest {
  imageBase64: string
  notes?: string
  autoCompleteSwap?: boolean
}

export interface VerifyRgpReturnResponse {
  verified: boolean
  confidence: number
  matchedSku: boolean
  quantityMatched: boolean
  conditionOk: boolean
  discrepancies: string[]
  reasoning: string
  gatePass: GatePass
  swap: Swap | null
}
