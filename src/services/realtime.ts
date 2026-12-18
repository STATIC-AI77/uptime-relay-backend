import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { RealtimeChannels, type RealtimeEventPayload } from '../../contract/events.ts'
import { logger } from '../helpers/index.ts'

let supabaseClient: SupabaseClient | null = null

function getSupabaseClient(): SupabaseClient | null {
  if (supabaseClient) return supabaseClient
  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY
  if (!url || !key) return null
  supabaseClient = createClient(url, key)
  return supabaseClient
}

/**
 * Publishes a typed Realtime event to a Supabase Realtime channel (`unit:{id}` or `crisis:{id}`).
 * Gracefully logs and continues if Supabase credentials are not configured (e.g., local unit tests).
 */
export async function publishRealtimeEvent(
  channelName: string,
  payload: RealtimeEventPayload
): Promise<void> {
  const client = getSupabaseClient()
  if (!client) {
    logger.debug({ channelName, event: payload.event }, 'Realtime skipped (no Supabase env)')
    return
  }

  const channel = client.channel(channelName)
  await channel.send({
    type: 'broadcast',
    event: payload.event,
    payload,
  })
}

export const publishToUnit = (unitId: string, payload: RealtimeEventPayload) =>
  publishRealtimeEvent(RealtimeChannels.unit(unitId), payload)

export const publishToCrisis = (crisisId: string, payload: RealtimeEventPayload) =>
  publishRealtimeEvent(RealtimeChannels.crisis(crisisId), payload)
