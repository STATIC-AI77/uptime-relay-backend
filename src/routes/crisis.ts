import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { searchCrisisRescueOptions } from '../services/crisisSearch.ts'

const crisisSearchSchema = z
  .object({
    requestingUnitId: z.string().min(1),
    querySku: z.string().min(1).optional(),
    imageBase64: z.string().min(1).optional(),
    partDescription: z.string().optional(),
    category: z
      .enum([
        'BEARING',
        'V_BELT',
        'PROXIMITY_SENSOR',
        'SOLENOID_VALVE',
        'VFD_DRIVE',
        'HYDRAULIC_VALVE',
        'OTHER',
      ])
      .optional(),
    hourlyDowntimeCostInr: z.number().positive(),
    oemLeadTimeHours: z.number().positive().optional(),
  })
  .refine((d) => Boolean(d.querySku || d.imageBase64), {
    message: 'Either querySku or imageBase64 must be provided',
  })

export const crisisRouter = Router()

crisisRouter.post('/search', async (req: Request, res: Response) => {
  const parsed = crisisSearchSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid crisis search request', details: parsed.error.issues })
    return
  }

  const result = await searchCrisisRescueOptions(parsed.data)
  res.status(200).json(result)
})
