# MeetSync Frontend

Modern, production-ready frontend application built with Next.js 14, React, and TypeScript.

## Features

- 🎨 Beautiful, modern UI with Tailwind CSS
- 🎥 WebRTC video conferencing
- 📱 Responsive design
- 🔐 Secure authentication
- ⚡ Real-time updates with Socket.io
- 📊 GraphQL and REST API integration

## Getting Started

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

## Project Structure

```
src/
├── app/              # Next.js app router pages
├── components/       # React components
├── contexts/         # React contexts
└── lib/              # Utilities and helpers
```

## Key Components

- `VideoRoom` - WebRTC video conferencing component
- `AuthContext` - Authentication state management
- Dashboard - Meeting management interface

## Environment Variables

- `NEXT_PUBLIC_API_URL` - Backend API URL
- `NEXT_PUBLIC_SIGNALING_URL` - WebRTC signaling server URL
- `NEXT_PUBLIC_AI_SERVICE_URL` - AI service URL

