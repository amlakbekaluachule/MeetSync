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
COPY packages/ai-service packages/ai-service
RUN npm run build --workspace=@meetsync/ai-service

FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/ai-service/dist ./dist
COPY --from=builder /app/packages/ai-service/package.json ./package.json
EXPOSE 5000
CMD ["node", "dist/index.js"]
