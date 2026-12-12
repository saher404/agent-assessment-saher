# 派生 Guest 镜像：官方 Guest + 业务代码 + 规则/契约 + yaml 解析依赖。
# 基础镜像按 digest 固定，与 deploy/versions.md §2 记录一致。
FROM ghcr.io/chaitin/agent-compose-guest@sha256:a99584629d9fe8c677683cdb6be88578b556a6e04e50abc5f1039424fdbefe73

USER root
WORKDIR /opt/baseline

COPY agent /opt/baseline/agent
COPY baseline /opt/baseline/baseline
COPY knowledge /opt/baseline/knowledge
COPY schemas /opt/baseline/schemas
COPY package.json /opt/baseline/package.json

# 规则文件解析依赖随仓库携带，避免构建期联网；Guest 运行时直接 require。
COPY node_modules/yaml /opt/baseline/node_modules/yaml

RUN mkdir -p /var/lib/baseline-agent && chmod 0777 /var/lib/baseline-agent

WORKDIR /opt/baseline
