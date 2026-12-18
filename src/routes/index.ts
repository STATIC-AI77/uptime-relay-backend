import type { Application } from 'express'
import { crisisRouter } from './crisis.ts'
import { pingsRouter } from './pings.ts'
import { swapsRouter } from './swaps.ts'

export function routes(app: Application): void {
  app.use('/api/crisis', crisisRouter)
  app.use('/api', pingsRouter)
  app.use('/api', swapsRouter)
}
