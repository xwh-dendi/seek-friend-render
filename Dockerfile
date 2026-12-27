# 通用容器镜像：不依赖 Render Blueprint，任何支持 Docker 的免费平台都能跑。
# 平台注入的 PORT 会覆盖此处默认值（Render=10000，Koyeb=最低暴露端口）。
FROM node:20-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
ENV PORT=8000
ENV HOST=0.0.0.0
EXPOSE 8000
CMD ["node", "src/server.js"]
