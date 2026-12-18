# AGENTS.md

Project-specific instructions for AI coding assistants. `CLAUDE.md` is a symlink to this file.

## Overview

**UptimeRelay Backend** — Hyperlocal Industrial Downtime Exchange for MIDC & MIHAN (Nagpur).
Node.js / Express 5 API with TypeScript, PostgreSQL via Drizzle ORM, Supabase (Postgres, Realtime, Storage), Zod validation, and Pino structured logging.

## Tooling Baselines

- **Package manager:** `pnpm` (`corepack enable`)
- **Runtime:** Node.js `>=22.13`
- **ESLint flat config:** `eslint.config.js`
- **Prettier:** `.prettierrc.json` — no semi, single quotes, 100-col, `trailingComma: "es5"`
- **Vitest:** unit tests with coverage
- **TypeScript strict:** ESM + `.ts` import extensions (`@/` → `src/`)

## Common Commands

```bash
pnpm dev           # tsx watch + pino-pretty
pnpm build         # pkgroll ESM bundle
pnpm tsc:check     # strict typecheck, no emit
pnpm lint          # eslint --fix --max-warnings 0
pnpm format        # prettier --write
pnpm test          # vitest --run --coverage
```

### Database

```bash
pnpm migrate:create   # drizzle-kit generate
pnpm migrate          # drizzle-kit migrate
pnpm migrate:push     # drizzle-kit push (dev)
pnpm seed             # idempotent MIDC seed data
pnpm studio           # drizzle-kit studio
```

## Architecture

### Core Domain Tables (`src/schema.ts`)
- `units` — MIDC/MIHAN factories, bearing/electrical dealers, and CNC/rewinding shops (with lat/lng, mock GSTIN, Trust Score)
- `ghost_inventory` — probabilistic stock records extracted from registers/CSVs/invoices
- `sku_equivalents` — deterministic cross-brand equivalence matrix (bearings, V-belts, sensors, solenoid valves)
- `crisis_requests` — active factory breakdown searches & hourly downtime burn rate
- `pings` — 60-second targeted micro-pings to candidate units
- `swaps` — Atomic Borrow-and-Replace state machine (`OPEN -> PINGING -> CONFIRMED -> ESCROW_LOCKED -> RGP_ISSUED -> RESTOCK_ORDERED`)
- `gate_passes` — signed QR Returnable Gate Pass (RGP) records
- `cluster_pools` — co-owned safety-stock pools for repeat breakdown SKUs

### Realtime
Uses **Supabase Realtime** channels (`unit:{id}` for Storekeeper phones, `crisis:{id}` for Factory A console) instead of a custom WebSocket server.

### Contract
`contract/types.ts` and `contract/events.ts` are the single source of truth shared with the frontend.
