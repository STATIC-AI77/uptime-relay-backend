import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { logger } from '../helpers/index.ts'

let storageClient: SupabaseClient | null = null

function getStorageClient(): SupabaseClient | null {
  if (storageClient) return storageClient
  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY
  if (!url || !key) return null
  storageClient = createClient(url, key)
  return storageClient
}

function sanitizeSegment(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
}

function extensionFromMime(mimeType: string): string {
  if (mimeType.includes('png')) return 'png'
  if (mimeType.includes('webp')) return 'webp'
  return 'jpg'
}

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp'])
const MAX_IMAGE_BYTES = 5 * 1024 * 1024 // 5 MB

function isValidImageMagicBytes(buf: Buffer): boolean {
  if (buf.length < 12) return false
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true
  // PNG: 89 50 4E 47
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true
  // WEBP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return true
  }
  return false
}

/**
 * Uploads a base64-encoded material image to Supabase Storage under `<orgId>/<itemName>-<ts>.<ext>`
 * and returns its public URL. Enforces MIME allowlist, 5 MB max size, and magic-byte validation.
 */
export async function uploadMaterialImage(params: {
  orgId: string
  itemName: string
  imageBase64: string
  contentType?: string
}): Promise<string> {
  const mimeType = (params.contentType ?? 'image/jpeg').toLowerCase()
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    throw new Error('Unsupported image type. Allowed: jpeg, png, webp')
  }

  const ext = extensionFromMime(mimeType)
  const cleanBase64 = params.imageBase64.replace(/^data:[^;]+;base64,/, '')
  const buffer = Buffer.from(cleanBase64, 'base64')

  if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
    throw new Error('Image size must be between 1 byte and 5 MB')
  }

  if (!isValidImageMagicBytes(buffer)) {
    throw new Error('Invalid image file contents')
  }

  const orgSegment = sanitizeSegment(params.orgId) || 'org'
  const itemSegment = sanitizeSegment(params.itemName) || 'item'
  const objectPath = `${orgSegment}/${itemSegment}-${Date.now()}.${ext}`
  const bucket = process.env.SUPABASE_STORAGE_BUCKET || 'material-images'

  const client = getStorageClient()
  if (!client) {
    logger.debug({ objectPath }, 'Supabase Storage skipped (no Supabase env)')
    return `https://storage.uptimerelay.local/${bucket}/${objectPath}`
  }

  const { error } = await client.storage.from(bucket).upload(objectPath, buffer, {
    contentType: mimeType,
    upsert: true,
  })

  if (error) {
    logger.warn({ error, objectPath }, 'Supabase Storage upload failed')
    throw new Error(`Image upload failed: ${error.message}`)
  }

  const { data } = client.storage.from(bucket).getPublicUrl(objectPath)
  return data.publicUrl
}
