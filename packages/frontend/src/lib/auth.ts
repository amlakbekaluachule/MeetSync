import axios from 'axios'

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000'

export interface User {
  id: string
  email: string
  firstName: string
  lastName: string
  avatar?: string
}

export interface AuthResponse {
  user: User
  token: string
}

export async function login(email: string, password: string): Promise<AuthResponse> {
  const response = await axios.post(`${API_URL}/api/auth/login`, {
    email,
    password,
  })
  
  if (typeof window !== 'undefined') {
    localStorage.setItem('token', response.data.token)
    localStorage.setItem('user', JSON.stringify(response.data.user))
  }
  
  return response.data
}

export async function register(
  email: string,
  password: string,
  firstName: string,
  lastName: string
): Promise<AuthResponse> {
  const response = await axios.post(`${API_URL}/api/auth/register`, {
    email,
    password,
    firstName,
    lastName,
  })
  
  if (typeof window !== 'undefined') {
    localStorage.setItem('token', response.data.token)
    localStorage.setItem('user', JSON.stringify(response.data.user))
  }
  
  return response.data
}

export function logout(): void {
  if (typeof window !== 'undefined') {
    localStorage.removeItem('token')
    localStorage.removeItem('user')
  }
}

export function getToken(): string | null {
  if (typeof window === 'undefined') return null
  return localStorage.getItem('token')
}

export function getUser(): User | null {
  if (typeof window === 'undefined') return null
  const userStr = localStorage.getItem('user')
  return userStr ? JSON.parse(userStr) : null
}

export async function getServerSession(): Promise<User | null> {
  return null
}

