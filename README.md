<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:082f49,55:0369a1,100:38bdf8&height=200&section=header&text=%F0%9F%97%93%EF%B8%8F%20MeetSync&fontSize=48&fontColor=ffffff&animation=fadeIn&fontAlignY=38&desc=Video%20Conferencing%20with%20AI-Powered%20Scheduling&descAlignY=58&descSize=16" width="100%" alt="MeetSync — Video Conferencing with AI-Powered Scheduling" />

**Production-ready video conferencing with calendar intelligence.**<br/>
Meet, schedule, and sync — without the back-and-forth.

<br/>

<a href="https://github.com/amlakbekaluachule/MeetSync/stargazers"><img src="https://img.shields.io/github/stars/amlakbekaluachule/MeetSync?style=for-the-badge&color=38bdf8&logo=github&logoColor=white&label=Stars" alt="GitHub stars" /></a>
<a href="https://github.com/amlakbekaluachule/MeetSync/network/members"><img src="https://img.shields.io/github/forks/amlakbekaluachule/MeetSync?style=for-the-badge&color=0369a1&logo=github&logoColor=white&label=Forks" alt="GitHub forks" /></a>
<a href="https://github.com/amlakbekaluachule/MeetSync/issues"><img src="https://img.shields.io/github/issues/amlakbekaluachule/MeetSync?style=for-the-badge&color=082f49&logo=github&logoColor=white&label=Issues" alt="GitHub issues" /></a>

<br/>

<a href="https://amlakbekaluachule.github.io/MeetSync/"><img src="https://img.shields.io/badge/%F0%9F%9A%80_Live_Demo-Try_it_now-34d399?style=for-the-badge" alt="Live Demo" /></a>

**[▶ Open the live demo](https://amlakbekaluachule.github.io/MeetSync/)** — meeting command center with a
multi-timezone availability heatmap, smart scheduling with fairness scoring, drag-to-create
calendar, and a simulated video room. Simulated participants, real scheduling logic, zero install.

<br/>

<img src="https://img.shields.io/badge/Next.js_14-000000?style=flat-square&logo=next.js&logoColor=white" alt="Next.js 14" />
<img src="https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
<img src="https://img.shields.io/badge/WebRTC-333333?style=flat-square&logo=webrtc&logoColor=white" alt="WebRTC" />
<img src="https://img.shields.io/badge/Socket.io-010101?style=flat-square&logo=socketdotio&logoColor=white" alt="Socket.io" />
<img src="https://img.shields.io/badge/Node.js-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js" />
<img src="https://img.shields.io/badge/PostgreSQL-316192?style=flat-square&logo=postgresql&logoColor=white" alt="PostgreSQL" />
<img src="https://img.shields.io/badge/Redis-DC382D?style=flat-square&logo=redis&logoColor=white" alt="Redis" />
<img src="https://img.shields.io/badge/Docker-2496ED?style=flat-square&logo=docker&logoColor=white" alt="Docker" />

</div>

---

## ✨ Features

| | Feature | What it does |
|---|---|---|
| 🎥 | **Video conferencing** | High-quality video/audio over peer-to-peer WebRTC, with optional Janus SFU |
| 🖥️ | **Screen sharing** | Present anything, to everyone, in real time |
| 💬 | **Real-time chat** | In-meeting messaging over Socket.io |
| ⏺️ | **Recording-ready schema** | Recording/chat models in Prisma, ready for capture pipelines |
| 🤖 | **AI scheduling** | Calendar intelligence that finds the right time automatically |
| 📅 | **Calendar integration** | Google Calendar sync (Outlook connection model included) |
| 🔐 | **Enterprise auth** | Secure authentication with user and room management |
| 📊 | **GraphQL + REST APIs** | Apollo GraphQL alongside REST for meetings, users, and calendar |
| 🔁 | **Meeting lifecycle** | REST reschedule (host-only), cancel-as-status, and participant RSVP; REST and GraphQL share one time-range validator (end after start, ≤ 24 h) |

---

## 🏗️ Architecture

```mermaid
flowchart LR
    A[👥 Participants] --> B[Next.js 14 Frontend<br/>TypeScript · React · Tailwind]
    B --> C[Backend API<br/>Node.js · Express · GraphQL + REST]
    B --> D[Signaling Server<br/>Socket.io]
    D --> E[Janus WebRTC SFU<br/>media routing]
    C --> F[🤖 AI Service<br/>TypeScript scheduling intelligence]
    C --> G[(PostgreSQL)]
    C --> H[(Redis cache)]
```

MeetSync is a microservices monorepo (npm workspaces):

- **Frontend** — Next.js 14 with TypeScript, React, and Tailwind CSS
- **Backend API** — Node.js/Express with TypeScript, GraphQL, and REST
- **Signaling Server** — Node.js with Socket.io for WebRTC signaling
- **AI Service** — TypeScript/Express AI scheduling and calendar intelligence (OpenAI optional; deterministic scheduling fallback built in)
- **Database** — PostgreSQL for persistent data, Redis for caching
- **Media Server** — Janus WebRTC server for SFU functionality

---

## 🔬 Advanced systems

Seven subsystems go well beyond the starter feature set. Each is
self-contained, dependency-light, and covered by deterministic tests
(`npm test` — 144 checks across the workspaces, plus the 36-check
`npm run smoke` end-to-end suite).

### SFU-lite media routing — `packages/signaling/src/sfu/`
- **GCC-style bandwidth estimation** (`BandwidthEstimator.ts`): a
  delay-based congestion estimator implemented from scratch —
  inter-arrival delay variation, a least-squares trendline filter, an
  adaptive-threshold overuse detector, and AIMD rate control, in the
  spirit of draft-ietf-rmcat-gcc (a simplification, not a libwebrtc port).
  Two hardening details: reordered packets never move the delay
  filter's reference pointers (one late packet used to inject a
  ~500 ms phantom swing into the cumulative delay), and when packets
  carry sequence numbers a GCC-style **loss controller** caps the
  delay controller — epoch loss above 10% forces a decrease, 2–10%
  holds — because a policer dropping 20% of packets leaves the
  survivors' spacing pristine and the delay filter blind.
- **Adaptive jitter buffer** (`JitterBuffer.ts`): RFC 3550
  interarrival jitter estimation drives a target playout delay
  (min + 4·J, clamped to [20 ms, 300 ms]) that grows within a few
  packets of a jitter burst and relaxes back on calm paths; playout
  times are anchored on the first packet, and packets arriving after
  their own playout time are dropped and counted as late.
- **Simulcast layer selection** (`Simulcast.ts`): a 180p/360p/720p
  ladder with headroom budgeting and hysteresis — downgrades are
  immediate, upgrades require margin, so streams don't flap.
- **Selective forwarding** (`SfuRouter.ts`): per-subscriber budget
  allocation with active-speaker priority and forward/drop accounting.
  Tests drive it with synthetic packet/RTT traces and verify layer
  switching when a subscriber's bandwidth collapses and recovers.
- **Call-quality prediction** (`QualityPredictor.ts`): the estimator
  and jitter buffer describe the present; this projects it. Recent
  loss/jitter samples are fit with least-squares trends and projected
  60 s ahead through a documented MOS model, yielding a
  stable / watch / degrading outlook that fires while the call still
  sounds acceptable — a steadily congesting path is flagged before
  its MOS crosses the impairment line. It is a linear extrapolation
  and says so: step changes (a Wi-Fi handover) are invisible to it.
  The demo room shows the outlook next to the network meter, with a
  "Simulate congestion" toggle driving the same model.

### Live transcription pipeline — `packages/ai-service/src/services/TranscriptionService.ts`
Chunk-wise caption assembly (interim replacement, out-of-order final
sorting, utterance merging), speaker labels from audio-track metadata,
caption latency percentiles (mean / p50 / p95 / max), and a
token-indexed searchable transcript store with per-speaker speaking
time. Scope, stated honestly: this module performs **no speech
recognition** — in production chunks arrive from an STT provider, and
offline it replays scripted caption fixtures (`ScriptedCaptionSource`).
Alongside the boolean store, `TranscriptSearch.ts` provides a
**BM25-ranked index** (k1 = 1.2, b = 0.75, non-negative idf) with
optional speaker filtering — the boolean index can only say a segment
matches; BM25 ranks the segment the discussion happened in above the
one that mentions the term in passing.

### Meeting intelligence — `packages/ai-service/src/services/MeetingIntelligence.ts`
Deterministic, rule-based extraction over transcript segments —
explicitly not an LLM. Speech patterns (`I will …`, `Priya will … by
Friday`, `we decided …`) yield action items with owners and resolved
due dates, plus decisions, a structured summary (speaking share,
topics), a markdown rendering, and a follow-up email draft grouped by
owner. Due-date resolution covers ISO dates, `by EOD` / `by tomorrow`,
`by <weekday>`, `by next <weekday>` (a week later than the plain
form), `due <weekday>`, `by end of week`, and `in N days` — each
phrase is stripped from the extracted task text. Every extraction
records which pattern fired, and the summary discloses that phrasings
outside the pattern set may be missed.

### Talk-time analytics — `packages/ai-service/src/services/TalkTimeAnalytics.ts`
Per-speaker talk share, turn counts, and interruption detection over
transcript segments: a turn that starts while a different speaker
still holds the floor (beyond a 250 ms cross-talk grace window)
counts as an interruption, for both the interrupter and the speaker
cut off. The meeting-health summary reports a balance score
(normalised Shannon entropy of the talk shares, 0–100), a
balanced / uneven / dominated verdict, and monologue flags for
single turns of two minutes or more. The module is explicit that
overlap timing cannot distinguish a welcomed interjection from a
hostile cut-off — it reports the timing fact, not a judgement. The
demo's Analytics section runs the same analysis over a sample
transcript.

### Action-item tracking — `packages/ai-service/src/services/ActionItemTracker.ts`
Extracted commitments become tracked items with a creation date and
status. The aging report buckets open items into overdue / due
today / due this week / later / unscheduled, ranks overdue items by
lateness, and reports the age of the oldest open item; a per-person
view groups open items by owner, worst offender first. All day
arithmetic is calendar-date arithmetic: due dates and "today" are
compared as YYYY-MM-DD dates (with "today" resolved in the viewer's
IANA timezone), so differences stay exact across DST transitions —
a Saturday-to-Monday span over the spring-forward is 2 days, not
the 1 day a millisecond-floor computation would claim. The demo's
Follow-through section runs the same bucketing over sample items.

### Meeting cost estimation — `packages/ai-service/src/services/MeetingCost.ts`
Cost per meeting is the sum over participants of loaded hourly rate
× duration, computed in integer cents with per-person rounding to
the nearest cent, so the per-person breakdown always reconciles
exactly with the headline total. The rate card (role → cents/hour)
is an explicit input — the bundled defaults are labelled
illustrative examples — and an unknown role throws rather than
silently costing a participant at $0. Recurring series are costed
as per-meeting cost × an explicit occurrence count. The demo's
Analytics section exposes the same estimator with editable rates,
duration, and series inputs.

### Timezone-correct scheduling — `packages/ai-service/src/services/AvailabilityEngine.ts`
Availability intersection in each participant's **local** working
hours, converted with the real IANA tz database (via `Intl`) instead
of a fixed UTC window. Offsets are evaluated per instant, so DST
transitions — including the March/October weeks where the US and EU
change clocks on different dates and the transatlantic overlap moves
by an hour — are handled correctly. Slots are ranked by mid-workday
preference across all participants. Covered by dedicated DST-boundary
tests (spring-forward, fall-back, and both mismatch weeks). On top of
the engine, `ConflictResolver.ts` works from the organizer's end:
given a proposed time it diagnoses *why* it fails per participant
(busy / outside-hours / non-working-day, with the clashing interval
or local window named) and returns ranked alternative slots ordered
by distance from the proposal, each with per-participant local times
and its signed shift — the tests pin the 2027 mismatch weeks, where
the same 13:30 UTC proposal is a conflict on Mar 8 and viable on
Mar 15 purely because the US moved its clocks first.

---

## 🚀 Quick Start

Requires Node.js ≥ 18 and npm ≥ 9.

**Option A — Docker (whole stack):**

```bash
git clone https://github.com/amlakbekaluachule/MeetSync.git
cd MeetSync
cp .env.example .env   # optional; dev defaults work out of the box
docker compose up --build
```

Frontend http://localhost:3000 · Backend http://localhost:4000/health ·
Signaling http://localhost:3001/health · AI service http://localhost:5000/health.
Add `--profile janus` to also run the optional Janus SFU.

**Option B — Local dev:**

```bash
git clone https://github.com/amlakbekaluachule/MeetSync.git
cd MeetSync
npm install
cp .env.example .env
docker compose up -d postgres redis   # or point DATABASE_URL/REDIS_URL at your own
npm run db:migrate
npm run db:seed                        # optional demo user (see .env.example)
npm run dev                            # backend + signaling + AI + frontend
```

`OPENAI_API_KEY` and Google Calendar credentials are optional — without
them the AI service uses deterministic scheduling and skips calendar sync.
See [`.env.example`](.env.example) for every variable.

**Verify:** `npm run typecheck && npm test && npm run build && npm run smoke`

**Deploy / scale:** one-click topology in [`render.yaml`](render.yaml) (backend + signaling +
AI + frontend + Postgres + Redis); architecture and scaling playbook in
[`docs/SCALING.md`](docs/SCALING.md). The static live demo lives in [`docs/`](docs/)
(GitHub Pages, `main` branch `/docs` folder).

---

<div align="center">

Built by [**Amlakbekalu Achule**](https://github.com/amlakbekaluachule) · Columbia University

<sub>If MeetSync helps you or sparks an idea, a ⭐ helps other builders find it.</sub>

</div>
