# 部署用法

`deploy/compose.yml` 管常驻基础设施（OctoBus + agent-compose daemon）。项目自身的
Guest、调度器与触发器由根目录 `agent-compose.yml` 管理（T01 落地）。

## 为什么命令里要带 `--env-file`

`-f deploy/compose.yml` 会把 Compose 的项目目录切到 `deploy/`，而 `.env` 放在仓库根，
所以必须显式指定，否则 `${AGENT_COMPOSE_AUTH_TOKEN:?}` 会直接报缺值（已实测）。

## 首次部署

```sh
cd /root/agent-assessment
cp .env.example .env                     # .env 已在 .gitignore 中
openssl rand -hex 32                     # 填入 AGENT_COMPOSE_AUTH_TOKEN
openssl rand -hex 32                     # 填入 OCTOBUS_BOOTSTRAP_ADMIN_TOKEN

# 只校验不落地（实测退出码 0 后再继续）
docker compose --env-file .env -f deploy/compose.yml config

docker compose --env-file .env -f deploy/compose.yml up -d
docker compose --env-file .env -f deploy/compose.yml ps
```

## 挂载路径以 `deploy/` 为基准

compose 的相对路径相对 **compose 文件所在目录**，所以 `.env` 里的 `./data`、`./evidence`
实际落在 `deploy/data`、`deploy/evidence`（已在本机实测）。生产部署建议把这两个变量改成
绝对路径，避免误以为在仓库根；两者都已写入 `.gitignore`。

## 固定镜像版本

`deploy/versions.md` 记录实测 digest。部署时应把镜像引用改成 `@sha256:` 形式，例如：

```yaml
image: ghcr.io/chaitin/octobus@sha256:377409360a3d54f8e058340a7fb4874a994f18d11d35ba8f7cae0bec23a724a6
```

`latest` 只用于首次探测引用是否存在，不作为可复现的部署输入。

## 网络与可达性约定

- OctoBus **不发布宿主端口**，只经 `baseline-net` 供 Guest 调用。
- agent-compose 控制面只绑定 `127.0.0.1:7410`，公网不可达。
- 本机实测 Docker Hub 不可达、ghcr.io 文档可列举但 blob 传输被限速（详见
  `deploy/versions.md` §3），镜像来源与传递方式以该表为准。
