'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useAuth } from '@/contexts/AuthContext'
import axios from 'axios'
import Link from 'next/link'

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000'

interface Meeting {
  id: string
  title: string
  description?: string
  startTime: string
  endTime: string
  status: string
  roomId: string
  host: {
    id: string
    firstName: string
    lastName: string
    email: string
  }
  participants: Array<{
    id: string
    user: {
      id: string
      firstName: string
      lastName: string
      email: string
    }
  }>
}

export default function DashboardPage() {
  const { user, loading: authLoading, logout } = useAuth()
  const router = useRouter()
  const [meetings, setMeetings] = useState<Meeting[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!authLoading && !user) {
      router.push('/login')
    }
  }, [user, authLoading, router])

  useEffect(() => {
    if (user) {
      fetchMeetings()
    }
  }, [user])

  const fetchMeetings = async () => {
    try {
      const token = localStorage.getItem('token')
      const response = await axios.get(`${API_URL}/api/meetings`, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      })
      setMeetings(response.data)
    } catch (error) {
      console.error('Error fetching meetings:', error)
    } finally {
      setLoading(false)
    }
  }

  if (authLoading || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-lg">Loading...</div>
      </div>
    )
  }

  if (!user) {
    return null
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <nav className="bg-white shadow-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex justify-between h-16">
            <div className="flex items-center">
              <h1 className="text-xl font-bold text-primary-600">MeetSync</h1>
            </div>
            <div className="flex items-center space-x-4">
              <span className="text-gray-700">
                {user.firstName} {user.lastName}
              </span>
              <button
                onClick={logout}
                className="text-gray-600 hover:text-gray-900 px-3 py-2 rounded-md text-sm font-medium"
              >
                Logout
              </button>
            </div>
          </div>
        </div>
      </nav>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="flex justify-between items-center mb-8">
          <h2 className="text-2xl font-bold text-gray-900">My Meetings</h2>
          <Link
            href="/meetings/new"
            className="bg-primary-600 text-white px-4 py-2 rounded-md hover:bg-primary-700 transition-colors"
          >
            New Meeting
          </Link>
        </div>

        <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
          {meetings.map((meeting) => (
            <div
              key={meeting.id}
              className="bg-white rounded-lg shadow p-6 hover:shadow-lg transition-shadow"
            >
              <h3 className="text-lg font-semibold text-gray-900 mb-2">
                {meeting.title}
              </h3>
              {meeting.description && (
                <p className="text-gray-600 text-sm mb-4">{meeting.description}</p>
              )}
              <div className="text-sm text-gray-500 mb-4">
                <p>
                  {new Date(meeting.startTime).toLocaleString()} -{' '}
                  {new Date(meeting.endTime).toLocaleString()}
                </p>
                <p className="mt-1">Host: {meeting.host.firstName} {meeting.host.lastName}</p>
                <p className="mt-1">{meeting.participants.length} participant(s)</p>
              </div>
              <Link
                href={`/meetings/${meeting.roomId}`}
                className="block w-full text-center bg-primary-600 text-white px-4 py-2 rounded-md hover:bg-primary-700 transition-colors"
              >
                Join Meeting
              </Link>
            </div>
          ))}
        </div>

        {meetings.length === 0 && (
          <div className="text-center py-12">
            <p className="text-gray-500">No meetings scheduled</p>
            <Link
              href="/meetings/new"
              className="mt-4 inline-block text-primary-600 hover:text-primary-700"
            >
              Create your first meeting
            </Link>
          </div>
        )}
      </main>
    </div>
  )
}

