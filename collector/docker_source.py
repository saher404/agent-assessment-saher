"""Docker 运行态的只读数据源。

真实实现只从 `docker inspect` 里取白名单字段并立即投影为 `ContainerView`，
原始 inspect 结果不落盘、不进日志。测试用 `FixtureSource` 提供同样的投影，
避免在 Windows 开发机上依赖 Docker。
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from dataclasses import dataclass, field
from typing import Dict, List, Optional


class SourceUnavailable(RuntimeError):
    """Docker 守护进程或 CLI 不可用。"""


@dataclass
class ContainerView:
    ref: str
    labels: Dict[str, str] = field(default_factory=dict)
    state: str = "unknown"
    network_mode: str = ""
    ports: Dict[str, Optional[List[Dict[str, str]]]] = field(default_factory=dict)
    exposed: Dict[str, dict] = field(default_factory=dict)
    networks: List[str] = field(default_factory=list)
    created: str = ""


class DockerCliSource:
    """通过 docker CLI 读取运行态。"""

    def __init__(self, docker_bin: Optional[str] = None, timeout: int = 20):
        self.docker_bin = docker_bin or shutil.which("docker") or "docker"
        self.timeout = timeout
        self._network_cache: Dict[str, dict] = {}

    def _run(self, args: List[str]) -> str:
        try:
            completed = subprocess.run(
                [self.docker_bin, *args],
                capture_output=True,
                text=True,
                timeout=self.timeout,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as error:
            raise SourceUnavailable(f"docker 调用失败: {error}") from error
        if completed.returncode != 0:
            message = (completed.stderr or completed.stdout or "").strip()
            raise SourceUnavailable(f"docker {' '.join(args)} 退出码 {completed.returncode}: {message}")
        return completed.stdout

    def check_available(self) -> None:
        self._run(["version", "--format", "{{.Server.Version}}"])

    def list_service_containers(self, project: str, service: str) -> List[ContainerView]:
        out = self._run(
            [
                "ps",
                "-aq",
                "--filter",
                f"label=com.docker.compose.project={project}",
                "--filter",
                f"label=com.docker.compose.service={service}",
            ]
        )
        refs = [line.strip() for line in out.splitlines() if line.strip()]
        views: List[ContainerView] = []
        for ref in refs:
            raw = self._run(["inspect", "--format", "{{json .}}", ref])
            try:
                document = json.loads(raw)
            except json.JSONDecodeError as error:
                raise SourceUnavailable(f"容器 {ref} 的 inspect 输出不是 JSON") from error
            views.append(_project_inspect(ref, document))
        return views

    def _network_document(self, network: str) -> dict:
        if network in self._network_cache:
            return self._network_cache[network]
        document: dict = {}
        try:
            raw = self._run(["network", "inspect", "--format", "{{json .}}", network])
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                document = parsed
        except (SourceUnavailable, json.JSONDecodeError):
            document = {}
        self._network_cache[network] = document
        return document

    def network_enable_ipv6(self, network: str) -> Optional[bool]:
        value = self._network_document(network).get("EnableIPv6")
        return value if isinstance(value, bool) else None

    def network_driver(self, network: str) -> Optional[str]:
        value = self._network_document(network).get("Driver")
        return value if isinstance(value, str) and value else None

    def daemon_json_ipv6(self) -> Optional[bool]:
        path = "/etc/docker/daemon.json"
        try:
            with open(path, "r", encoding="utf-8") as handle:
                document = json.load(handle)
        except (OSError, json.JSONDecodeError):
            return None
        value = document.get("ipv6")
        return value if isinstance(value, bool) else None


class FixtureSource:
    """从固定目录读取预置的 Docker 结果，供离线回归与契约用例使用。"""

    def __init__(self, directory: str):
        self.directory = directory
        with open(os.path.join(directory, "service.json"), "r", encoding="utf-8") as handle:
            self.fixture = json.load(handle)

    def check_available(self) -> None:
        if self.fixture.get("daemon") != "ok":
            raise SourceUnavailable("fixture: docker daemon 不可用")

    def list_service_containers(self, project: str, service: str) -> List[ContainerView]:
        views: List[ContainerView] = []
        for item in self.fixture.get("containers", []):
            labels = item.get("labels", {})
            if labels.get("com.docker.compose.project") != project:
                continue
            if labels.get("com.docker.compose.service") != service:
                continue
            views.append(
                ContainerView(
                    ref=item.get("ref", ""),
                    labels=labels,
                    state=item.get("state", "unknown"),
                    network_mode=item.get("network_mode", ""),
                    ports=item.get("ports", {}),
                    exposed=item.get("exposed", {}),
                    networks=item.get("networks", []),
                    created=item.get("created", ""),
                )
            )
        return views

    def network_enable_ipv6(self, network: str) -> Optional[bool]:
        entry = (self.fixture.get("networks") or {}).get(network) or {}
        value = entry.get("enable_ipv6")
        return value if isinstance(value, bool) else None

    def network_driver(self, network: str) -> Optional[str]:
        entry = (self.fixture.get("networks") or {}).get(network) or {}
        value = entry.get("driver")
        return value if isinstance(value, str) and value else "bridge"

    def daemon_json_ipv6(self) -> Optional[bool]:
        document = self.fixture.get("daemon_json") or {}
        value = document.get("ipv6")
        return value if isinstance(value, bool) else None


def _project_inspect(ref: str, document: dict) -> ContainerView:
    """把 docker inspect 的结果投影成白名单字段。"""
    config = document.get("Config") or {}
    state = document.get("State") or {}
    host_config = document.get("HostConfig") or {}
    settings = document.get("NetworkSettings") or {}
    return ContainerView(
        ref=ref,
        labels=dict(config.get("Labels") or {}),
        state=str(state.get("Status") or "unknown"),
        network_mode=str(host_config.get("NetworkMode") or ""),
        ports=dict(settings.get("Ports") or {}),
        exposed=dict(config.get("ExposedPorts") or {}),
        networks=sorted((settings.get("Networks") or {}).keys()),
        created=str(document.get("Created") or ""),
    )
