import 'dotenv/config'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { clusterPools, ghostInventory, skuEquivalents, units } from '../../schema.ts'
import { indexGhostInventoryVectors } from '../vectorIndexing.ts'
import {
  SEED_CLUSTER_POOLS,
  SEED_GHOST_INVENTORY,
  SEED_SKU_EQUIVALENTS,
  SEED_UNITS,
} from './seedData.ts'

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL
  if (!connectionString) {
    throw new Error('DATABASE_URL environment variable is required to run seed')
  }

  const pool = new Pool({ connectionString })
  const db = drizzle(pool)

  try {
    console.log('Seeding UptimeRelay MIDC & MIHAN dataset...')

    for (const unit of SEED_UNITS) {
      await db
        .insert(units)
        .values({
          ...unit,
          createdAt: new Date(unit.createdAt),
        })
        .onConflictDoNothing({ target: units.id })
    }

    for (const eq of SEED_SKU_EQUIVALENTS) {
      await db.insert(skuEquivalents).values(eq).onConflictDoNothing({ target: skuEquivalents.id })
    }

    for (const item of SEED_GHOST_INVENTORY) {
      await db
        .insert(ghostInventory)
        .values({
          ...item,
          lastPurchasedAt: item.lastPurchasedAt ? new Date(item.lastPurchasedAt) : null,
          createdAt: new Date(item.createdAt),
        })
        .onConflictDoNothing({ target: ghostInventory.id })
    }

    for (const poolItem of SEED_CLUSTER_POOLS) {
      await db
        .insert(clusterPools)
        .values(poolItem)
        .onConflictDoNothing({ target: clusterPools.id })
    }

    console.log(
      `Seeded ${SEED_UNITS.length} units, ${SEED_SKU_EQUIVALENTS.length} SKU equivalents, ${SEED_GHOST_INVENTORY.length} ghost inventory items, and ${SEED_CLUSTER_POOLS.length} cluster pools.`
    )

    try {
      const vectorized = await indexGhostInventoryVectors(SEED_GHOST_INVENTORY)
      console.log(`Vectorize indexed ${vectorized} seeded ghost inventory items.`)
    } catch (err) {
      console.warn('Non-fatal Vectorize indexing error during seed:', err)
    }
  } finally {
    await pool.end()
  }
}

main().catch((err) => {
  console.error('Seed failed:', err)
  process.exit(1)
})
