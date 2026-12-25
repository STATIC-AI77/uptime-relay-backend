import type { Application } from 'express'
import { billingsRouter } from './billings.ts'
import { clusterRouter } from './cluster.ts'
import { crisisRouter } from './crisis.ts'
import { demoRouter } from './demo.ts'
import { inventoryRouter } from './inventory.ts'
import { ordersRouter } from './orders.ts'
import { orgsRouter } from './orgs.ts'
import { pingsRouter } from './pings.ts'
import { rgpRouter } from './rgp.ts'
import { swapsRouter } from './swaps.ts'

export function routes(app: Application): void {
  app.use('/api/crisis', crisisRouter)
  app.use('/api/inventory', inventoryRouter)
  app.use('/api/cluster', clusterRouter)
  app.use('/api/demo', demoRouter)
  app.use('/api/orgs', orgsRouter)
  app.use('/api/orders', ordersRouter)
  app.use('/api', billingsRouter)
  app.use('/api', pingsRouter)
  app.use('/api', swapsRouter)
  app.use('/api', rgpRouter)
}
