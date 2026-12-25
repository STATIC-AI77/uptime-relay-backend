import { randomUUID } from 'node:crypto'
import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import type { Unit } from '../../contract/types.ts'
import { logger } from '../helpers/index.ts'
import { units } from '../schema.ts'
import { db } from '../services/db/drizzle.ts'

const ensureOrgSchema = z.object({
  userId: z.string().min(1),
  email: z.string().email().optional(),
  phone: z.string().min(1).optional(),
  contactPhone: z.string().min(1).optional(),
  orgName: z.string().min(1).optional(),
  zone: z.enum(['HINGNA_MIDC', 'BUTIBORI_MIDC', 'MIHAN']).optional(),
  type: z.enum(['FACTORY', 'DEALER', 'CNC_WORKSHOP', 'REWIND_SHOP']).optional(),
})

// Maps userId -> Unit (minimal org)
export const userOrgStore = new Map<string, Unit>()

export const orgsRouter = Router()

/**
 * POST /api/orgs/ensure
 * Auto-creates a minimal org (Unit) for a user on first login if they don't have one yet.
 */
orgsRouter.post('/ensure', async (req: Request, res: Response) => {
  const parsed = ensureOrgSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid org payload', details: parsed.error.issues })
    return
  }

  const { userId, email, phone, contactPhone, orgName, zone, type } = parsed.data
  const resolvedPhone = contactPhone ?? phone ?? '+91-9823000000'
  const existing = userOrgStore.get(userId)
  if (existing) {
    res.status(200).json({
      org: {
        ...existing,
        email: existing.email ?? (existing.contactName.includes('@') ? existing.contactName : null),
        phone: existing.phone ?? existing.contactPhone,
      },
      created: false,
    })
    return
  }

  const fallbackName = email
    ? `${email.split('@')[0]} Industrial Unit`
    : `MIDC Unit ${userId.slice(0, 6)}`
  const newOrg: Unit = {
    id: `unit_${randomUUID().slice(0, 8)}`,
    name: orgName ?? fallbackName,
    type: type ?? 'FACTORY',
    zone: zone ?? 'HINGNA_MIDC',
    address: 'Hingna MIDC, Nagpur',
    lat: 21.1105,
    lng: 78.9785,
    gstin: '27AAACU0000A1Z5',
    contactName: email ?? userId,
    contactPhone: resolvedPhone,
    email: email ?? null,
    phone: resolvedPhone,
    trustScore: 80,
    swapsCompleted: 0,
    createdAt: new Date().toISOString(),
  }

  userOrgStore.set(userId, newOrg)

  if (process.env.DATABASE_URL) {
    try {
      await db
        .insert(units)
        .values({
          id: newOrg.id,
          name: newOrg.name,
          type: newOrg.type,
          zone: newOrg.zone,
          address: newOrg.address,
          lat: newOrg.lat,
          lng: newOrg.lng,
          gstin: newOrg.gstin,
          contactName: newOrg.contactName,
          contactPhone: newOrg.contactPhone,
          trustScore: newOrg.trustScore,
          swapsCompleted: newOrg.swapsCompleted,
          createdAt: new Date(newOrg.createdAt),
        })
        .onConflictDoNothing({ target: units.id })
    } catch (err) {
      logger.warn({ err }, 'Failed to persist auto-created org to DB')
    }
  }

  res.status(201).json({ org: newOrg, created: true })
})
