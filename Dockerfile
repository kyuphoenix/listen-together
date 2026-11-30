# 使用官方 Node.js 22 Alpine 作为基础镜像（轻量且原生自带 node:sqlite DatabaseSync）
FROM node:22-alpine

# 安装 tzdata 以支持在容器中通过环境变量配置时区（如 TZ=Asia/Shanghai）
RUN apk add --no-cache tzdata

WORKDIR /app

# 设置生产环境变量
ENV NODE_ENV=production \
    PORT=3000 \
    CONFIG_PATH=/app/data/config.json \
    DB_PATH=/app/data/listen.db

# 拷贝依赖描述文件并安装生产依赖
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

# 拷贝项目源代码与资源文件
COPY . .

# 创建持久化数据目录
RUN mkdir -p /app/data

# 暴露服务端口
EXPOSE 3000

# 声明持久化数据卷挂载点
VOLUME ["/app/data"]

# 容器启动命令
CMD ["node", "server.js"]
