# 控制面容器镜像（草稿，未构建/未验证）。
# 仅包含 server/ 与 package.json；控制台静态资源在 server/web 下。
FROM node:22-alpine

WORKDIR /app
COPY package.json ./package.json
COPY server ./server

ENV NODE_ENV=production
EXPOSE 8787
USER node
CMD ["node", "server/standalone.mjs"]
