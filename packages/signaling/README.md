# MeetSync Signaling Server

WebRTC signaling server for real-time peer-to-peer communication.

## Features

- 🔌 Socket.io-based signaling
- 🎥 WebRTC peer connection management
- 📺 Screen sharing support
- 💬 Real-time chat
- 🔊 Audio/video controls
- 🏠 Room management

## Development

```bash
npm install
npm run dev
```

## Socket Events

### Client → Server
- `join-room` - Join a meeting room
- `offer` - Send WebRTC offer
- `answer` - Send WebRTC answer
- `ice-candidate` - Send ICE candidate
- `chat-message` - Send chat message
- `toggle-audio` - Toggle audio mute
- `toggle-video` - Toggle video
- `start-screen-share` - Start screen sharing
- `stop-screen-share` - Stop screen sharing
- `leave-room` - Leave meeting room

### Server → Client
- `room-participants` - List of room participants
- `user-joined` - User joined notification
- `user-left` - User left notification
- `offer` - Receive WebRTC offer
- `answer` - Receive WebRTC answer
- `ice-candidate` - Receive ICE candidate
- `chat-message` - Receive chat message
- `user-audio-toggled` - Audio state change
- `user-video-toggled` - Video state change

## Environment Variables

- `PORT` - Server port (default: 3001)
- `JWT_SECRET` - JWT secret for authentication
- `JANUS_URL` - Janus WebRTC server URL
- `REDIS_URL` - Redis connection string
- `FRONTEND_URL` - Frontend URL for CORS

