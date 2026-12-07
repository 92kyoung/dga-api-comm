FROM node:26-alpine AS build
RUN npm install -g pnpm@12.23.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build && pnpm prune --prod

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production \
    LOG_DIR=/app/logs
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
RUN mkdir -p /app/logs && chown -R node:node /app/logs
USER node
# 파일 로그는 볼륨으로 노출하여 Promtail/Alloy 가 수집 후 Loki 로 전송
VOLUME ["/app/logs"]
EXPOSE 3000
CMD ["node", "dist/main.js"]
