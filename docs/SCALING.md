# MeetSync scaling guide

How MeetSync grows from a laptop demo to many concurrent rooms — what is
already wired in code, what to turn on at deploy time, and where the real
ceilings are. The [live demo](https://amlakbekaluachule.github.io/MeetSync/)
runs the scheduling logic in-browser with simulated participants; everything
below is about the real backend in `packages/`.

## Topology

```
                 ┌─────────────┐   HTTPS    ┌──────────────────┐
   Browser ─────▶│  Frontend   │───────────▶│  Backend API     │──▶ Postgres
                 │  (Next.js)  │  REST/GQL  │  Express+Apollo  │──▶ Redis (cache)
                 └──────┬──────┘            └──────────────────┘
                        │ WSS               ┌──────────────────┐
                        ├──────────────────▶│  Signaling       │──▶ Redis adapter
                        │                   │  Socket.io       │    (room fan-out)
                        │                   └────────┬─────────┘
                        │ WebRTC media               │ optional
                        ├─────────────── P2P mesh    ▼
                        │                   ┌──────────────────┐
                        └──────────────────▶│  Janus SFU       │
                                            └──────────────────┘
                 ┌─────────────┐            ┌──────────────────┐
                 │  AI service │───────────▶│  Postgres /      │
                 │  scheduling │            │  OpenAI (opt.)   │
                 └─────────────┘            └──────────────────┘
```

Every service is **stateless** (JWT auth, no server-side sessions), exposes
`/health`, logs with request ids, rate-limits, and shuts down gracefully on
SIGTERM — so replicas can be added behind a load balancer without code
changes. `render.yaml` at the repo root provisions the whole topology;
`docker compose up` runs it locally.

## Service by service

### Backend API (`packages/backend`)
- **Scale:** add replicas freely; JWT verification is local, state lives in
  Postgres/Redis. GraphQL introspection is off in production.
- **Rate limits:** 300 req/min/IP on `/api`, 30 per 15 min on `/api/auth`
  (tune with `RATE_LIMIT_API_MAX`, `RATE_LIMIT_AUTH_MAX`, `*_WINDOW_MS`).
  Limits are per-process; for strict global limits enforce the same windows
  in Redis or at the edge.
- **CORS:** `FRONTEND_URL` (comma-separated allow-list) + `CORS_ORIGINS`
  for extra origins such as the GitHub Pages demo.
- **Behind a proxy:** set `TRUST_PROXY=1` so rate limiting sees real client
  IPs from `X-Forwarded-For` (Render blueprint already does).

### Database (Postgres via Prisma)
- Pool size per replica: `DATABASE_POOL_SIZE` (default 10, applied as
  Prisma `connection_limit`; explicit params in `DATABASE_URL` win).
- Budget: `backend replicas × pool + ai replicas × pool < max_connections`.
  Example: 4 backend × 10 + 2 AI × 5 = 50 connections.
- Past that, front Postgres with **PgBouncer** (transaction mode) or Prisma
  Accelerate, and point `DATABASE_URL` at the pooler.
- Migrations: `prisma migrate deploy` runs on container start; run it as a
  release step instead once you have multiple replicas racing to migrate.

### Redis
- Backend uses it as an **optional cache** — the API boots and serves
  without it, so Redis loss degrades performance, not availability.
- Signaling uses it as the **Socket.io adapter** (below), where it is on
  the critical path for multi-instance rooms.
- Use `allkeys-lru` eviction; size for room fan-out, not data volume.

### Signaling (`packages/signaling`) — the interesting one
- **Single instance (default):** rooms live in memory (`RoomManager`),
  Socket.io's in-memory adapter. Fine for demos and small deployments.
- **Multi-instance:** set `REDIS_URL` and the server attaches
  `@socket.io/redis-adapter` automatically — `join-room`, offer/answer/ICE,
  chat, and toggles fan out across every replica, so participants in one
  room can land on different instances. Startup never blocks on Redis;
  adapter failure logs and continues single-instance.
- **Sticky sessions:** required if clients use the polling transport
  (Render/most LBs: enable session affinity), unnecessary for
  websocket-only clients. Prefer websockets (`transports: ['websocket']`)
  at scale to skip the polling handshake entirely.
- **Abuse bounds:** per-socket event budget (`SOCKET_EVENT_MAX` per
  `SOCKET_EVENT_WINDOW_MS`, default 300/10s) and
  `maxHttpBufferSize` (`SOCKET_MAX_BUFFER_BYTES`, default 1 MB).
- **Room state caveat:** `RoomManager` participant lists are per-instance;
  the adapter syncs *events*, not that map. For exact cross-instance
  rosters, move room membership to Redis hashes or query
  `io.in(room).fetchSockets()` (adapter-aware) — the next scaling step.

### Media: P2P mesh vs SFU
- **Peer-to-peer (default):** each participant uploads to every other
  participant — O(n²) streams. Great up to ~4–6 people, zero media servers.
- **Janus SFU (optional, `--profile janus` / `JANUS_URL`):** each
  participant uploads once; Janus forwards. This is how rooms grow to
  dozens/hundreds. Scale Janus by sharding rooms across SFU instances
  (room → SFU assignment in signaling) and giving each SFU real bandwidth;
  media, not signaling, is the expensive part.
- **TURN:** production WebRTC needs a TURN server (e.g. coturn) for
  participants behind symmetric NATs/firewalls; add it to the client's
  `iceServers` alongside STUN. Budget TURN bandwidth like SFU bandwidth.
- **Simulcast/SVC:** have clients publish multiple quality layers so the
  SFU can forward the right one per receiver instead of transcoding.

### AI service (`packages/ai-service`)
- Stateless; scale replicas freely. Deterministic scheduling
  (`findCommonSlots`) needs no external APIs, so it never becomes a
  hard dependency on OpenAI availability or quota.
- When `OPENAI_API_KEY` is set, ranking/summaries call OpenAI — bound cost
  with the API rate limit, cache summaries per meeting, and keep the
  deterministic fallback as the circuit breaker.
- Its Postgres pool is bounded separately (`DATABASE_POOL_SIZE`, default
  in the blueprint: 5).

### Frontend (`packages/frontend`)
- Next.js standalone output; scale replicas or put it behind a CDN.
  `NEXT_PUBLIC_*` URLs are baked at build time — rebuild when service
  URLs change.
- The GitHub Pages demo in `docs/` is fully static (CDN-served, infinite
  scale, zero backend) and can optionally health-check a deployed backend.

## Deploy checklist

1. `render.yaml` blueprint (or `docker compose up --build` locally).
2. Set `FRONTEND_URL`/`CORS_ORIGINS` to real origins; set the frontend's
   `NEXT_PUBLIC_*` URLs and redeploy it.
3. Confirm `JWT_SECRET` is identical across backend/signaling/AI
   (the blueprint's env group guarantees this).
4. Raise `numInstances` per service; check the connection budget above.
5. Enable sticky sessions on signaling if polling is allowed.
6. Add TURN + Janus when rooms outgrow the P2P mesh.
7. Watch: `/health` per service, request-id logs, 429 rates, Redis
   memory, Postgres connections, SFU bandwidth.
