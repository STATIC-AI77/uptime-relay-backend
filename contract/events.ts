import type { GatePass, PaymentStatus, Ping, Swap, SwapStatusValue } from './types.ts'

/**
 * UptimeRelay — Realtime Event Contract (Supabase Realtime)
 *
 * Channel naming conventions:
 * - `unit:{unitId}`   → Storekeeper / Dealer mobile device channel
 * - `crisis:{crisisId}` → Factory A Crisis Console channel
 */

export const RealtimeChannels = {
  unit: (unitId: string) => `unit:${unitId}` as const,
  crisis: (crisisId: string) => `crisis:${crisisId}` as const,
} as const

export const RealtimeEvents = {
  // Sent on `unit:{unitId}` when Factory A broadcasts a 60-second micro-ping
  PING_RECEIVED: 'ping.received',
  // Sent on `crisis:{crisisId}` when a Storekeeper responds (YES / NO)
  PING_RESPONDED: 'ping.responded',
  // Sent on `crisis:{crisisId}` and `unit:{lenderUnitId}` when swap state advances
  SWAP_STATUS_CHANGED: 'swap.status_changed',
  // Sent on `crisis:{crisisId}` and `unit:{lenderUnitId}` when QR RGP is generated
  GATE_PASS_ISSUED: 'gate_pass.issued',
  // Sent on `crisis:{crisisId}` when security scans QR RGP at the MIDC gate
  GATE_PASS_VERIFIED: 'gate_pass.verified',
  // Sent on `crisis:{crisisId}`, `unit:{borrowerUnitId}`, and `unit:{lenderUnitId}` on payment changes
  PAYMENT_UPDATED: 'payment.updated',
} as const

export type RealtimeEventName = (typeof RealtimeEvents)[keyof typeof RealtimeEvents]

// ---------------------------------------------------------------------------
// Event Payloads
// ---------------------------------------------------------------------------

export interface PingReceivedPayload {
  event: typeof RealtimeEvents.PING_RECEIVED
  ping: Ping
  requestingUnitName: string
  partName: string
  bountyInr: number
  expiresInSeconds: number
}

export interface PingRespondedPayload {
  event: typeof RealtimeEvents.PING_RESPONDED
  ping: Ping
  responderUnitName: string
  accepted: boolean
}

export interface SwapStatusChangedPayload {
  event: typeof RealtimeEvents.SWAP_STATUS_CHANGED
  swap: Swap
  previousStatus: SwapStatusValue
  newStatus: SwapStatusValue
}

export interface GatePassIssuedPayload {
  event: typeof RealtimeEvents.GATE_PASS_ISSUED
  gatePass: GatePass
}

export interface GatePassVerifiedPayload {
  event: typeof RealtimeEvents.GATE_PASS_VERIFIED
  rgpNumber: string
  swapId: string
  verifiedAt: string
}

export interface PaymentUpdatedPayload {
  event: typeof RealtimeEvents.PAYMENT_UPDATED
  swapId: string
  paymentStatus: PaymentStatus
  razorpayRefundId?: string | null
  revertMode?: string | null
}

export type RealtimeEventPayload =
  | PingReceivedPayload
  | PingRespondedPayload
  | SwapStatusChangedPayload
  | GatePassIssuedPayload
  | GatePassVerifiedPayload
  | PaymentUpdatedPayload
