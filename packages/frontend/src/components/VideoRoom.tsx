'use client'

import { useEffect, useRef, useState } from 'react'
import { io, Socket } from 'socket.io-client'
import { getToken } from '@/lib/auth'

interface VideoRoomProps {
  roomId: string
  userId: string
}

export function VideoRoom({ roomId, userId }: VideoRoomProps) {
  const [socket, setSocket] = useState<Socket | null>(null)
  const [localStream, setLocalStream] = useState<MediaStream | null>(null)
  const [remoteStreams, setRemoteStreams] = useState<Map<string, MediaStream>>(new Map())
  const [isMuted, setIsMuted] = useState(false)
  const [isVideoOff, setIsVideoOff] = useState(false)
  const [isScreenSharing, setIsScreenSharing] = useState(false)
  const [participants, setParticipants] = useState<any[]>([])

  const localVideoRef = useRef<HTMLVideoElement>(null)
  const remoteVideosRef = useRef<Map<string, HTMLVideoElement>>(new Map())
  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map())
  const localStreamRef = useRef<MediaStream | null>(null)
  const socketToUserRef = useRef<Map<string, string>>(new Map())

  const SIGNALING_URL = process.env.NEXT_PUBLIC_SIGNALING_URL || 'http://localhost:3001'

  useEffect(() => {
    const token = getToken()
    if (!token) return

    const newSocket = io(SIGNALING_URL, {
      auth: { token },
      transports: ['websocket', 'polling'],
    })

    newSocket.on('connect', () => {
      console.log('Connected to signaling server')
      newSocket.emit('join-room', { roomId })
    })

    newSocket.on('room-participants', (participants: any[]) => {
      setParticipants(participants)
    })

    newSocket.on('user-joined', async ({ userId: newUserId, socketId }: { userId: string; socketId: string }) => {
      console.log('User joined:', newUserId)
      await createPeerConnection(newUserId, socketId, newSocket)
    })

    newSocket.on('user-left', ({ userId: leftUserId }: { userId: string }) => {
      console.log('User left:', leftUserId)
      cleanupPeerConnection(leftUserId)
    })

    newSocket.on('offer', async ({ offer, fromSocketId, fromUserId }: any) => {
      await handleOffer(offer, fromSocketId, fromUserId, newSocket)
    })

    newSocket.on('answer', async ({ answer, fromSocketId }: any) => {
      await handleAnswer(answer, fromSocketId)
    })

    newSocket.on('ice-candidate', async ({ candidate, fromSocketId }: any) => {
      await handleIceCandidate(candidate, fromSocketId)
    })

    setSocket(newSocket)

    navigator.mediaDevices
      .getUserMedia({ video: true, audio: true })
      .then((stream) => {
        localStreamRef.current = stream
        setLocalStream(stream)
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = stream
        }
      })
      .catch((error) => {
        console.error('Error accessing media devices:', error)
      })

    return () => {
      newSocket.emit('leave-room', { roomId })
      newSocket.disconnect()
      localStreamRef.current?.getTracks().forEach((track) => track.stop())
      localStreamRef.current = null
      peerConnectionsRef.current.forEach((pc) => pc.close())
      peerConnectionsRef.current.clear()
    }
  }, [roomId])

  const createPeerConnection = async (targetUserId: string, targetSocketId: string, socket: Socket) => {
    const pc = new RTCPeerConnection({
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
      ],
    })

    const stream = localStreamRef.current
    if (stream) {
      stream.getTracks().forEach((track) => {
        pc.addTrack(track, stream)
      })
    }

    pc.ontrack = (event) => {
      const stream = event.streams[0]
      setRemoteStreams((prev) => {
        const newMap = new Map(prev)
        newMap.set(targetUserId, stream)
        return newMap
      })

      setTimeout(() => {
        const videoElement = remoteVideosRef.current.get(targetUserId)
        if (videoElement) {
          videoElement.srcObject = stream
        }
      }, 100)
    }

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        socket.emit('ice-candidate', {
          roomId,
          candidate: event.candidate,
          targetSocketId,
        })
      }
    }

    peerConnectionsRef.current.set(targetUserId, pc)
    socketToUserRef.current.set(targetSocketId, targetUserId)

    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    socket.emit('offer', {
      roomId,
      offer,
      targetSocketId,
    })
  }

  const handleOffer = async (offer: RTCSessionDescriptionInit, fromSocketId: string, fromUserId: string, socket: Socket) => {
    const pc = new RTCPeerConnection({
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
      ],
    })

    const stream = localStreamRef.current
    if (stream) {
      stream.getTracks().forEach((track) => {
        pc.addTrack(track, stream)
      })
    }

    pc.ontrack = (event) => {
      const stream = event.streams[0]
      setRemoteStreams((prev) => {
        const newMap = new Map(prev)
        newMap.set(fromUserId, stream)
        return newMap
      })

      setTimeout(() => {
        const videoElement = remoteVideosRef.current.get(fromUserId)
        if (videoElement) {
          videoElement.srcObject = stream
        }
      }, 100)
    }

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        socket.emit('ice-candidate', {
          roomId,
          candidate: event.candidate,
          targetSocketId: fromSocketId,
        })
      }
    }

    await pc.setRemoteDescription(new RTCSessionDescription(offer))
    const answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)

    socket.emit('answer', {
      roomId,
      answer,
      targetSocketId: fromSocketId,
    })

    peerConnectionsRef.current.set(fromUserId, pc)
    socketToUserRef.current.set(fromSocketId, fromUserId)
  }

  const handleAnswer = async (answer: RTCSessionDescriptionInit, fromSocketId: string) => {
    const peerId = socketToUserRef.current.get(fromSocketId)
    const pc = peerId ? peerConnectionsRef.current.get(peerId) : undefined

    if (pc) {
      await pc.setRemoteDescription(new RTCSessionDescription(answer))
    }
  }

  const handleIceCandidate = async (candidate: RTCIceCandidateInit, fromSocketId: string) => {
    const peerId = socketToUserRef.current.get(fromSocketId)
    const pc = peerId ? peerConnectionsRef.current.get(peerId) : undefined

    if (pc && candidate) {
      await pc.addIceCandidate(new RTCIceCandidate(candidate))
    }
  }

  const cleanupPeerConnection = (userId: string) => {
    const pc = peerConnectionsRef.current.get(userId)
    if (pc) {
      pc.close()
      peerConnectionsRef.current.delete(userId)
    }

    setRemoteStreams((prev) => {
      const newMap = new Map(prev)
      newMap.delete(userId)
      return newMap
    })
  }

  const toggleMute = () => {
    if (localStream) {
      localStream.getAudioTracks().forEach((track) => {
        track.enabled = isMuted
      })
      setIsMuted(!isMuted)
      if (socket) {
        socket.emit('toggle-audio', { roomId, isMuted: !isMuted })
      }
    }
  }

  const toggleVideo = () => {
    if (localStream) {
      localStream.getVideoTracks().forEach((track) => {
        track.enabled = isVideoOff
      })
      setIsVideoOff(!isVideoOff)
      if (socket) {
        socket.emit('toggle-video', { roomId, isVideoOff: !isVideoOff })
      }
    }
  }

  const startScreenShare = async () => {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })
      const videoTrack = stream.getVideoTracks()[0]
      
      if (localStream) {
        localStream.getVideoTracks().forEach((track) => track.stop())
        localStream.addTrack(videoTrack)
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = localStream
        }
      }

      peerConnectionsRef.current.forEach((pc) => {
        const sender = pc.getSenders().find((s) => s.track?.kind === 'video')
        if (sender && videoTrack) {
          sender.replaceTrack(videoTrack)
        }
      })

      setIsScreenSharing(true)
      if (socket) {
        socket.emit('start-screen-share', { roomId })
      }
    } catch (error) {
      console.error('Error starting screen share:', error)
    }
  }

  const stopScreenShare = async () => {
    if (localStream) {
      const videoTrack = localStream.getVideoTracks().find((track) => track.label.includes('screen'))
      if (videoTrack) {
        videoTrack.stop()
        localStream.removeTrack(videoTrack)
      }

      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false })
      const newVideoTrack = stream.getVideoTracks()[0]
      localStream.addTrack(newVideoTrack)
      if (localVideoRef.current) {
        localVideoRef.current.srcObject = localStream
      }

      peerConnectionsRef.current.forEach((pc) => {
        const sender = pc.getSenders().find((s) => s.track?.kind === 'video')
        if (sender && newVideoTrack) {
          sender.replaceTrack(newVideoTrack)
        }
      })
    }

    setIsScreenSharing(false)
    if (socket) {
      socket.emit('stop-screen-share', { roomId })
    }
  }

  const leaveRoom = () => {
    if (socket) {
      socket.emit('leave-room', { roomId })
      socket.disconnect()
    }
    localStream?.getTracks().forEach((track) => track.stop())
    peerConnectionsRef.current.forEach((pc) => pc.close())
  }

  return (
    <div className="flex flex-col h-screen bg-gray-900">
      <div className="flex-1 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 p-4">
        {/* Local video */}
        <div className="relative bg-black rounded-lg overflow-hidden">
          <video
            ref={localVideoRef}
            autoPlay
            muted
            playsInline
            className="w-full h-full object-cover"
          />
          <div className="absolute bottom-2 left-2 bg-black bg-opacity-50 text-white px-2 py-1 rounded text-sm">
            You {isMuted && '(Muted)'} {isVideoOff && '(Video Off)'}
          </div>
        </div>

        {/* Remote videos */}
        {Array.from(remoteStreams.entries()).map(([userId, stream]) => (
          <div key={userId} className="relative bg-black rounded-lg overflow-hidden">
            <video
              ref={(el) => {
                if (el) {
                  remoteVideosRef.current.set(userId, el)
                  if (el.srcObject !== stream) el.srcObject = stream
                }
              }}
              autoPlay
              playsInline
              className="w-full h-full object-cover"
            />
            <div className="absolute bottom-2 left-2 bg-black bg-opacity-50 text-white px-2 py-1 rounded text-sm">
              Participant {userId.slice(0, 8)}
            </div>
          </div>
        ))}
      </div>

      {/* Controls */}
      <div className="bg-gray-800 p-4 flex justify-center space-x-4">
        <button
          onClick={toggleMute}
          className={`px-4 py-2 rounded-full ${
            isMuted ? 'bg-red-600' : 'bg-gray-700'
          } text-white hover:bg-opacity-80 transition-colors`}
        >
          {isMuted ? 'Unmute' : 'Mute'}
        </button>
        <button
          onClick={toggleVideo}
          className={`px-4 py-2 rounded-full ${
            isVideoOff ? 'bg-red-600' : 'bg-gray-700'
          } text-white hover:bg-opacity-80 transition-colors`}
        >
          {isVideoOff ? 'Turn On Video' : 'Turn Off Video'}
        </button>
        <button
          onClick={isScreenSharing ? stopScreenShare : startScreenShare}
          className="px-4 py-2 rounded-full bg-gray-700 text-white hover:bg-opacity-80 transition-colors"
        >
          {isScreenSharing ? 'Stop Sharing' : 'Share Screen'}
        </button>
        <button
          onClick={leaveRoom}
          className="px-4 py-2 rounded-full bg-red-600 text-white hover:bg-red-700 transition-colors"
        >
          Leave
        </button>
      </div>
    </div>
  )
}

