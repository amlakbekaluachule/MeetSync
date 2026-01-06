'use client'

import { useEffect, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { useAuth } from '@/contexts/AuthContext'
import { VideoRoom } from '@/components/VideoRoom'
import axios from 'axios'

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000'

export default function MeetingPage() {
  const params = useParams()
  const router = useRouter()
  const { user, loading } = useAuth()
  const [meeting, setMeeting] = useState<any>(null)
  const [loadingMeeting, setLoadingMeeting] = useState(true)

  const roomId = params.roomId as string

  useEffect(() => {
    if (!loading && !user) {
      router.push('/login')
    }
  }, [user, loading, router])

  useEffect(() => {
    if (user && roomId) {
      fetchMeeting()
    }
  }, [user, roomId])

  const fetchMeeting = async () => {
    try {
      const token = localStorage.getItem('token')
      const response = await axios.get(`${API_URL}/api/meetings/room/${roomId}`, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      })
      setMeeting(response.data)
    } catch (error) {
      console.error('Error fetching meeting:', error)
      router.push('/dashboard')
    } finally {
      setLoadingMeeting(false)
    }
  }

  if (loading || loadingMeeting) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-lg">Loading meeting...</div>
      </div>
    )
  }

  if (!user || !meeting) {
    return null
  }

  return (
    <div className="h-screen">
      <VideoRoom roomId={roomId} userId={user.id} />
    </div>
  )
}

