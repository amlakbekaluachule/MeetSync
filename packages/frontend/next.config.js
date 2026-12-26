const path = require('path')

const nextConfig = {
  reactStrictMode: true,
  experimental: {
    // Monorepo: trace files from the workspace root so the standalone
    // output contains the hoisted node_modules it needs at runtime.
    outputFileTracingRoot: path.join(__dirname, '../../'),
  },
  output: 'standalone',
  env: {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000',
    NEXT_PUBLIC_SIGNALING_URL: process.env.NEXT_PUBLIC_SIGNALING_URL || 'http://localhost:3001',
    NEXT_PUBLIC_AI_SERVICE_URL: process.env.NEXT_PUBLIC_AI_SERVICE_URL || 'http://localhost:5000',
  },
}

module.exports = nextConfig

