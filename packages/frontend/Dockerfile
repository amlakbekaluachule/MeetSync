# Build context is the monorepo root (see docker-compose.yml).
FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/backend/package.json packages/backend/
COPY packages/signaling/package.json packages/signaling/
COPY packages/ai-service/package.json packages/ai-service/
COPY packages/frontend/package.json packages/frontend/
RUN npm ci --no-audit --no-fund

FROM deps AS builder
ARG NEXT_PUBLIC_API_URL=http://localhost:4000
ARG NEXT_PUBLIC_SIGNALING_URL=http://localhost:3001
ARG NEXT_PUBLIC_AI_SERVICE_URL=http://localhost:5000
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL \
    NEXT_PUBLIC_SIGNALING_URL=$NEXT_PUBLIC_SIGNALING_URL \
    NEXT_PUBLIC_AI_SERVICE_URL=$NEXT_PUBLIC_AI_SERVICE_URL
COPY packages/frontend packages/frontend
RUN npm run build --workspace=@meetsync/frontend

FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
# Standalone output (outputFileTracingRoot = repo root) mirrors the
# monorepo layout: server entry is packages/frontend/server.js.
COPY --from=builder /app/packages/frontend/.next/standalone ./
COPY --from=builder /app/packages/frontend/.next/static ./packages/frontend/.next/static
COPY --from=builder /app/packages/frontend/public ./packages/frontend/public
EXPOSE 3000
CMD ["node", "packages/frontend/server.js"]
