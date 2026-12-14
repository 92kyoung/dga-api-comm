FROM node:26-alpine AS build
RUN npm install -g pnpm@12.23.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build && pnpm prune --prod

FROM node:26-alpine
WORKDIR /app
# 로그 경로는 app_configs LOG_DIR (기본 logs → WORKDIR 기준 /app/logs)
ENV NODE_ENV=production
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
RUN mkdir -p /app/logs && chown -R node:node /app/logs
USER node
# 파일 로그는 볼륨으로 노출. 수집 방식(수집기·저장소)은 각 환경의 인프라 정책을 따른다
VOLUME ["/app/logs"]
EXPOSE 3000
CMD ["node", "dist/main.js"]
