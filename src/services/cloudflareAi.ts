import { logger } from '../helpers/index.ts'

function getTextModel(): string {
  return process.env.CLOUDFLARE_TEXT_MODEL || '@cf/meta/llama-3.1-8b-instruct'
}

function getVisionModel(): string {
  return process.env.CLOUDFLARE_VISION_MODEL || '@cf/meta/llama-3.2-11b-vision-instruct'
}

function getEmbedModel(): string {
  return process.env.CLOUDFLARE_EMBED_MODEL || '@cf/baai/bge-m3'
}

interface CloudflareAiResult {
  response?: string
  description?: string
  choices?: Array<{ message?: { content?: string } }>
}

function extractAiText(result?: CloudflareAiResult): string | null {
  if (!result) return null
  return result.choices?.[0]?.message?.content ?? result.response ?? result.description ?? null
}

function getCloudflareCreds(): { accountId: string; apiToken: string } | null {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
  const apiToken = process.env.CLOUDFLARE_API_TOKEN
  if (!accountId || !apiToken) return null
  return { accountId, apiToken }
}

function parseJsonFromAiText<T>(raw: string): T | null {
  const trimmed = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()

  const candidates: string[] = [trimmed]
  const arrStart = trimmed.indexOf('[')
  const arrEnd = trimmed.lastIndexOf(']')
  const objStart = trimmed.indexOf('{')
  const objEnd = trimmed.lastIndexOf('}')

  if (arrStart !== -1 && arrEnd > arrStart && objStart !== -1 && objEnd > objStart) {
    if (arrStart < objStart) {
      candidates.push(trimmed.slice(arrStart, arrEnd + 1), trimmed.slice(objStart, objEnd + 1))
    } else {
      candidates.push(trimmed.slice(objStart, objEnd + 1), trimmed.slice(arrStart, arrEnd + 1))
    }
  } else {
    if (arrStart !== -1 && arrEnd > arrStart) candidates.push(trimmed.slice(arrStart, arrEnd + 1))
    if (objStart !== -1 && objEnd > objStart) candidates.push(trimmed.slice(objStart, objEnd + 1))
  }

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as T
    } catch {
      // try next candidate
    }
  }
  return null
}

export async function runCloudflareTextJson<T>(
  prompt: string,
  timeoutMs = 6000
): Promise<T | null> {
  const creds = getCloudflareCreds()
  if (!creds) return null

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${creds.accountId}/ai/run/${getTextModel()}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creds.apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messages: [{ role: 'user', content: prompt }],
          max_tokens: 1024,
        }),
        signal: controller.signal,
      }
    )
    if (!res.ok) {
      logger.warn({ status: res.status }, 'Cloudflare Workers AI text HTTP error')
      return null
    }
    const data = (await res.json()) as { result?: CloudflareAiResult }
    const text = extractAiText(data.result)
    if (!text) return null
    return parseJsonFromAiText<T>(text)
  } catch (err) {
    logger.warn({ err }, 'Cloudflare Workers AI text call failed')
    return null
  } finally {
    clearTimeout(timeout)
  }
}

export async function runCloudflareVisionJson<T>(
  prompt: string,
  imageBase64: string,
  timeoutMs = 15000
): Promise<T | null> {
  const creds = getCloudflareCreds()
  if (!creds) return null

  const cleanBase64 = imageBase64.replace(/^data:[^;]+;base64,/, '')
  const imageBytes = Array.from(Buffer.from(cleanBase64, 'base64'))

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${creds.accountId}/ai/run/${getVisionModel()}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creds.apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          prompt,
          image: imageBytes,
          max_tokens: 1024,
        }),
        signal: controller.signal,
      }
    )
    if (!res.ok) {
      logger.warn({ status: res.status }, 'Cloudflare Workers AI vision HTTP error')
      return null
    }
    const data = (await res.json()) as { result?: CloudflareAiResult }
    const text = extractAiText(data.result)
    if (!text) return null
    return parseJsonFromAiText<T>(text)
  } catch (err) {
    logger.warn({ err }, 'Cloudflare Workers AI vision call failed')
    return null
  } finally {
    clearTimeout(timeout)
  }
}

export async function embedTextsWithCloudflare(texts: string[]): Promise<number[][] | null> {
  const creds = getCloudflareCreds()
  if (!creds || texts.length === 0) return null

  try {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${creds.accountId}/ai/run/${getEmbedModel()}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creds.apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ text: texts }),
      }
    )
    if (!res.ok) return null
    const data = (await res.json()) as { result?: { data?: number[][] } }
    return data.result?.data ?? null
  } catch (err) {
    logger.warn({ err }, 'Cloudflare batch embedding failed')
    return null
  }
}

export async function embedTextWithCloudflare(text: string): Promise<number[] | null> {
  const vectors = await embedTextsWithCloudflare([text])
  return vectors?.[0] ?? null
}

export interface VectorizeUpsertRecord {
  id: string
  values: number[]
  metadata?: Record<string, string | number | boolean>
}

export async function upsertVectorize(records: VectorizeUpsertRecord[]): Promise<number> {
  const creds = getCloudflareCreds()
  const indexName = process.env.CLOUDFLARE_VECTORIZE_INDEX
  if (!creds || !indexName || records.length === 0) return 0

  try {
    const ndjson = records.map((r) => JSON.stringify(r)).join('\n')
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${creds.accountId}/vectorize/v2/indexes/${indexName}/upsert`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creds.apiToken}`,
          'Content-Type': 'application/x-ndjson',
        },
        body: ndjson,
      }
    )
    if (!res.ok) return 0
    return records.length
  } catch (err) {
    logger.warn({ err }, 'Cloudflare Vectorize upsert failed')
    return 0
  }
}

export async function queryVectorize(
  vector: number[],
  topK = 3
): Promise<Array<{ id: string; score: number }> | null> {
  const creds = getCloudflareCreds()
  const indexName = process.env.CLOUDFLARE_VECTORIZE_INDEX
  if (!creds || !indexName) return null

  try {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${creds.accountId}/vectorize/v2/indexes/${indexName}/query`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creds.apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ vector, topK }),
      }
    )
    if (!res.ok) return null
    const data = (await res.json()) as {
      result?: { matches?: Array<{ id: string; score: number }> }
    }
    return data.result?.matches ?? null
  } catch (err) {
    logger.warn({ err }, 'Cloudflare Vectorize query failed')
    return null
  }
}
