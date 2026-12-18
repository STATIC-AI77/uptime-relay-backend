import type { Application } from 'express'
import { crisisRouter } from './crisis.ts'

export function routes(app: Application): void {
  app.use('/api/crisis', crisisRouter)
}
