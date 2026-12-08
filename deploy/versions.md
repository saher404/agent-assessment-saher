# 固定版本与运行环境实测记录

本文件只记录实测值；未实测项单列在“待验”表中，不以计划值代替。

## 1. 已实测（2026-12-08/09，上海时间）

| 项目 | 实测值 | 命令/来源 |
|---|---|---|
| 开发实例 | `i-bp1dx00nhy56mp5aofqf`（`launch-advisor-20261208`），`ecs.e-c1m2.xlarge`，`cn-hangzhou`，状态 `Running` | `workbench list ecs -r cn-hangzhou`，退出码 0 |
| 实例网络 | 私网 `172.16.174.131`，公网 `120.26.184.224` | 同上 |
| 操作系统 | Ubuntu 24.04.5 LTS，内核 `6.8.0-151-generic`，架构 `Linux x86_64` | `cat /etc/os-release`、`uname -sm` |
| 规格 | 4 vCPU；MemTotal 7.4 GiB；根分区 40G，可用 36G | `nproc`、`/proc/meminfo`、`df -hP /` |
| 预装工具 | `git`、`python3`、`curl`、`apt-get` | `command -v` |
| Docker | client `29.10.1` / server `29.10.1`；storage `overlayfs`；root `/var/lib/docker` | `docker version --format ...`、`docker info` |
| Docker Compose | v5.8.1（compose 插件） | `docker compose version` |
| Docker 安装源 | `mirrors.aliyun.com/docker-ce/linux/ubuntu noble stable`，官方 GPG | `/etc/apt/sources.list.d/docker.list` |
| apt 源 | `mirrors.cloud.aliyuncs.com` | `grep` `/etc/apt/sources.list*` |
| 本机 Workbench CLI | v1.0.6，commit `a1c3d17`，ZIP SHA-256 `95b356629ed071fa6c5887d3136f9d86d55dec3202b97b6b268c0b59f0cd4588` | `workbench version`；详见 `docs/aliyun-workbench.md` |
| 本机 Node / npm | v22.23.2 / 9.1.1；`node:sqlite` 可加载（带 ExperimentalWarning） | `node -v`、`npm -v`、`node -e` |
| 本机 Python | 3.14.7（`python`）；`python3` 别名指向 3.7，不使用 | `py -0p` |

## 2. 镜像引用（题面地址 ghcr.io）

2026-12-09 00:38 用 `docker buildx imagetools inspect` 核对，三个地址均存在并返回 OCI image index：

| 镜像 | tag | index digest | 平台 |
|---|---|---|---|
| `ghcr.io/chaitin/octobus` | `latest` | `sha256:377409360a3d54f8e058340a7fb4874a994f18d11d35ba8f7cae0bec23a724a6` | linux/amd64、linux/arm64 |
| `ghcr.io/chaitin/agent-compose` | `latest` | `sha256:3117226250256b03d25815bd1bb584ade5ac225b83f55d527be122b8b75a61e8` | 待补完整矩阵 |
| `ghcr.io/chaitin/agent-compose-guest` | `latest` | `sha256:a99584629d9fe8c677683cdb6be88578b556a6e04e50abc5f1039424fdbefe73` | 待补完整矩阵 |

`latest` 不是可复现引用：部署时改用 `@sha256:` 形式固定 digest，并把实际使用的 digest 回填到本表。

## 3. 出站可达性实测

| 目标 | 时间 | 结果 |
|---|---|---|
| `https://mirrors.aliyun.com` | 00:11 | 301，可用 |
| `https://mirrors.aliyun.com/docker-ce/linux/ubuntu/gpg` | 00:17 | 200，可下载 |
| `https://download.docker.com` | 00:11 / 00:15 | 根路径 200，但 GPG 文件 `curl -fsSL` 被重置（`curl: (35)`） |
| `https://ghcr.io/v2/` | 00:38 | 401（正常，需鉴权） |
| `https://registry-1.docker.io/v2/` | 00:38 | 连接失败（000） |
| `https://auth.docker.io/v2/` | 00:38 | 连接失败（000） |

结论：Docker Hub 直连不可用；镜像统一走 ghcr.io，Docker 安装走阿里云 docker-ce 镜像源。

## 4. 待验（尚无实测依据）

| 项目 | 依据 | 当前状态 |
|---|---|---|
| 三个镜像 amd64 平台 digest 与实际拉取 | T00 退出条件“可重拉” | 拉取进行中，完成后回填本表 |
| 工作树 `/root/agent-assessment` | T00 | 尚未上传 |
| `docker compose config` 校验 | T00 | `deploy/compose.yml` 草稿已落地，未校验 |
| 两个 daemon 的 `restart: always` 与状态查询 | T00 | 尚未 `up` |
| Guest 内 `node:sqlite` 可加载性、SDK 版本 | T00 | 需先起 daemon 并创建 Guest |
| SSH 安全组与考官入口 | T00 / T10 | 未配置 |
