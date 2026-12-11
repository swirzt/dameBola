FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json ./packages/shared/
COPY packages/server/package.json packages/server/tsconfig.json ./packages/server/

RUN npm install --workspace=@damebola/shared --workspace=@damebola/server

COPY packages/shared/src ./packages/shared/src
COPY packages/server/src ./packages/server/src

RUN npm run build -w @damebola/shared && npm run build -w @damebola/server

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV DAMEBOLA_PORT=4567

COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/shared/package.json ./packages/shared/
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/packages/server/package.json ./packages/server/
COPY --from=builder /app/packages/server/dist ./packages/server/dist
COPY packages/server/public ./packages/server/public

EXPOSE 4567

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- http://127.0.0.1:${DAMEBOLA_PORT}/health || exit 1

CMD ["node", "packages/server/dist/index.js"]
