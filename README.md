# UptimeRelay Backend

Hyperlocal Industrial Downtime Exchange for MIDC & MIHAN (Nagpur).

## Stack

- **API:** Express 5 + TypeScript
- **Database & ORM:** PostgreSQL + Drizzle ORM
- **Realtime & Storage:** Supabase Realtime (`unit:{id}`, `crisis:{id}`) & Supabase Storage (shelf photos)
- **Validation & Logging:** Zod + Pino

## Quick Start

```bash
cp .env.example .env
pnpm install
pnpm migrate:push
pnpm seed
pnpm dev
```

Healthcheck: `GET /health`

## Key Endpoints

- `POST /api/crisis/search` — 3-Tier Survival Waterfall + Downtime Economics ranking
- `POST /api/crisis/:id/ping` — Dispatch 60s micro-pings to top-N matched units
- `POST /api/pings/:id/respond` — Storekeeper `YES_IN_STOCK` / `UNAVAILABLE` + shelf photo
- `POST /api/swaps` — Atomic Borrow-and-Replace state machine + 15% Urgency Bounty + auto-restock PO
- `POST /api/swaps/:id/rgp` & `GET /api/rgp/verify/:token` — QR Returnable Gate Pass generation & verification
- `POST /api/inventory/ingest` — Multimodal Ghost Inventory extraction (image/PDF/CSV)
- `GET /api/cluster/immunity` — Repeat breakdown pools & Factory Trust Score leaderboard
- `POST /api/demo/reset` — 1-click demo state reset
