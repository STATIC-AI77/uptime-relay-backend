# Frontend Integration Guide — UptimeRelay Backend

The **UptimeRelay Backend** is live, migrated, and ready for integration with `https://junction-omega.vercel.app`.

---

## 1. Backend Base URL & CORS

- **Production API Base URL:** `https://b-uptimerelay.kintree.space`
- **Health Check:** `GET https://b-uptimerelay.kintree.space/health`
  - Expected response: `200 OK`
    ```json
    {
      "uptime": 12.34,
      "message": "Ok",
      "date": "2026-12-18T18:50:00.000Z"
    }
    ```
- **CORS Whitelisted Origins:**
  - `https://junction-omega.vercel.app`
  - `https://junction-omega-*.vercel.app` (Vercel preview deployments)
  - `http://localhost:3000`
  - `http://localhost:4000`

---

## 2. Frontend Environment Variables (Vercel & Local `.env`)

Set your API base URL environment variable (e.g. `VITE_API_BASE_URL` or `NEXT_PUBLIC_API_URL`) to:

```env
VITE_API_BASE_URL=https://b-uptimerelay.kintree.space
```

- Disable any mock-first adapter toggle so requests hit the live backend.
- Ensure `SUPABASE_URL` and `SUPABASE_ANON_KEY` (matching the backend's Supabase project) are configured in Vercel / frontend `.env` for Realtime channels:
  - Factory A Console: `crisis:{crisisId}`
  - Storekeeper Responder Phone: `unit:{unitId}`
  - Event contracts: `contract/events.ts`

---

## 3. Quick End-to-End Smoke Test Flow

Run through this sequence from the frontend to verify full integration:

1. **Reset Demo State:** `POST /api/demo/reset`
2. **Crisis Search (Text or Photo):** `POST /api/crisis/search`
   - Supports optional `imageBase64` (Snap & Search) and returns `aiExtraction` + ranked `options`.
3. **Smart Radar Ping:** `POST /api/crisis/:id/ping`
   - Returns `pings`, `rankedTargets`, and pushes `ping.received` via Supabase Realtime to Storekeeper phones.
4. **Storekeeper Respond:** `POST /api/pings/:id/respond`
5. **Atomic Swap + QR Gate Pass:**
   - `POST /api/swaps`
   - `POST /api/swaps/:id/rgp`
   - `GET /api/rgp/verify/:token`
6. **Cluster Immunity & Predictive Pools:** `GET /api/cluster/immunity?zone=HINGNA_MIDC`
   - Returns `pools`, `recommendations`, and `leaderboard`.

---

## 4. Detailed Contracts & New AI Endpoints

For full request/response JSON payloads and UI integration details for all AI & smart-routing endpoints, see:
- `docs/FRONTEND_AI_HANDOFF_PROMPT.md`
- `contract/types.ts`
- `contract/events.ts`
