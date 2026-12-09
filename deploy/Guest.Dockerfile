# 派生 Guest 镜像：官方 Guest + 业务代码 + 离线安装的 runtime SDK。
# 基础镜像按 digest 固定，与 deploy/versions.md §2 记录一致。
FROM ghcr.io/chaitin/agent-compose-guest@sha256:a99584629d9fe8c677683cdb6be88578b556a6e04e50abc5f1039424fdbefe73

USER root
WORKDIR /opt/baseline
COPY agent/package.json /opt/baseline/package.json
COPY agent /opt/baseline/agent

# 官方 Guest 自带离线 SDK 包；按上游 README 的离线安装方式使用，
# 缺失时才回退到 npm 公共源（此时构建机需能访问 registry）。
RUN set -eu; \
    if [ -f /opt/agent-compose/npm/agent-compose-runtime-sdk.tgz ]; then \
      npm install --offline --no-audit --no-fund /opt/agent-compose/npm/agent-compose-runtime-sdk.tgz; \
    else \
      npm install --no-audit --no-fund @chaitin-ai/agent-compose-runtime-sdk; \
    fi; \
    npm cache clean --force >/dev/null 2>&1 || true

# 业务状态卷挂载点（T05 使用）。
RUN mkdir -p /var/lib/baseline-agent && chmod 0777 /var/lib/baseline-agent

WORKDIR /opt/baseline
