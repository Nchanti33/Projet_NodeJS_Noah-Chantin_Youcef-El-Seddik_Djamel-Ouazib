# ─── Stage 1: Build ───────────────────────────────────────────────────────────
FROM node:22-alpine AS builder
WORKDIR /app

# Layer dependency install separately for cache efficiency
COPY package.json package-lock.json ./
COPY packages/framework/package.json ./packages/framework/
COPY apps/api/package.json           ./apps/api/

RUN npm ci

# Copy source and build both packages
COPY . .
RUN npm run build

# ─── Stage 2: Production runtime ──────────────────────────────────────────────
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production

# Install only production dependencies (pg, bcryptjs, jsonwebtoken)
COPY package.json package-lock.json ./
COPY packages/framework/package.json ./packages/framework/
COPY apps/api/package.json           ./apps/api/

RUN npm ci --omit=dev

# Copy the bundled application
COPY --from=builder /app/apps/api/dist ./apps/api/dist

# Persistent uploads directory
RUN mkdir -p /app/uploads && chown node:node /app/uploads

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:3000/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

CMD ["node", "apps/api/dist/index.js"]
