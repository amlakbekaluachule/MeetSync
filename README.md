<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:082f49,55:0369a1,100:38bdf8&height=200&section=header&text=%F0%9F%97%93%EF%B8%8F%20MeetSync&fontSize=48&fontColor=ffffff&animation=fadeIn&fontAlignY=38&desc=Video%20Conferencing%20with%20AI-Powered%20Scheduling&descAlignY=58&descSize=16" width="100%" alt="MeetSync — Video Conferencing with AI-Powered Scheduling" />

**Production-ready video conferencing with calendar intelligence.**<br/>
Meet, schedule, and sync — without the back-and-forth.

<br/>

<a href="https://github.com/amlakbekaluachule/MeetSync/stargazers"><img src="https://img.shields.io/github/stars/amlakbekaluachule/MeetSync?style=for-the-badge&color=38bdf8&logo=github&logoColor=white&label=Stars" alt="GitHub stars" /></a>
<a href="https://github.com/amlakbekaluachule/MeetSync/network/members"><img src="https://img.shields.io/github/forks/amlakbekaluachule/MeetSync?style=for-the-badge&color=0369a1&logo=github&logoColor=white&label=Forks" alt="GitHub forks" /></a>
<a href="https://github.com/amlakbekaluachule/MeetSync/issues"><img src="https://img.shields.io/github/issues/amlakbekaluachule/MeetSync?style=for-the-badge&color=082f49&logo=github&logoColor=white&label=Issues" alt="GitHub issues" /></a>

<br/><br/>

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
| 🎥 | **Video conferencing** | High-quality video/audio over WebRTC with a Janus SFU media server |
| 🖥️ | **Screen sharing** | Present anything, to everyone, in real time |
| 💬 | **Real-time chat** | In-meeting messaging over Socket.io |
| ⏺️ | **Meeting recording** | Capture sessions for later review |
| 🤖 | **AI scheduling** | Calendar intelligence that finds the right time automatically |
| 📅 | **Calendar integration** | Google Calendar and Outlook, in sync |
| 🔐 | **Enterprise auth** | Secure authentication with user and room management |
| 📊 | **Analytics** | Usage insights across meetings and teams |

---

## 🏗️ Architecture

```mermaid
flowchart LR
    A[👥 Participants] --> B[Next.js 14 Frontend<br/>TypeScript · React · Tailwind]
    B --> C[Backend API<br/>Node.js · Express · GraphQL + REST]
    B --> D[Signaling Server<br/>Socket.io]
    D --> E[Janus WebRTC SFU<br/>media routing]
    C --> F[🤖 AI Service<br/>Python scheduling intelligence]
    C --> G[(PostgreSQL)]
    C --> H[(Redis cache)]
```

MeetSync is a microservices monorepo (npm workspaces):

- **Frontend** — Next.js 14 with TypeScript, React, and Tailwind CSS
- **Backend API** — Node.js/Express with TypeScript, GraphQL, and REST
- **Signaling Server** — Node.js with Socket.io for WebRTC signaling
- **AI Service** — Python-based AI scheduling and calendar intelligence
- **Database** — PostgreSQL for persistent data, Redis for caching
- **Media Server** — Janus WebRTC server for SFU functionality

---

## 🚀 Quick Start

Requires Node.js ≥ 18 and npm ≥ 9.

```bash
git clone https://github.com/amlakbekaluachule/MeetSync.git
cd MeetSync

npm install
npm run dev        # backend + frontend together
```

Or bring the whole stack up with Docker:

```bash
docker-compose up --build
```

---

<div align="center">

Built by [**Amlakbekalu Achule**](https://github.com/amlakbekaluachule) · Columbia University

<sub>If MeetSync helps you or sparks an idea, a ⭐ helps other builders find it.</sub>

</div>
