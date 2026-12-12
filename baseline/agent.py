"""Agent 侧流程（Stage 2）：认领任务 -> 只读采集 -> 规则判定 -> 回传结果。

传输层可注入，便于离线测试；真实部署用 `https_transport` 走 mTLS 客户端证书。
结果只包含规则计数与平台摘要，不回传原始日志或敏感字段。
"""

import http.client
import json
import ssl
from urllib.parse import urlparse

from baseline.rules import evaluate

MAX_FINDINGS_IN_RESULT = 20


class AgentError(Exception):
    def __init__(self, kind, message):
        super().__init__(message)
        self.kind = kind


def bearer_transport(base_url, token, timeout=10):
    """测试/本机联调用：明文回环 HTTP + bearer 令牌。生产应使用 https_transport。"""
    url = urlparse(base_url)
    if url.scheme != "http" or url.hostname not in ("127.0.0.1", "localhost", "::1"):
        raise AgentError("configuration", "bearer_transport 只允许回环 HTTP")

    def call(method, path, body=None):
        connection = http.client.HTTPConnection(url.hostname, url.port or 80, timeout=timeout)
        payload = json.dumps(body) if body is not None else None
        headers = {"content-type": "application/json", "authorization": f"Bearer {token}"} if payload else {
            "authorization": f"Bearer {token}"
        }
        try:
            connection.request(method, path, body=payload, headers=headers)
            response = connection.getresponse()
            text = response.read().decode("utf-8")
            return response.status, (json.loads(text) if text else None)
        finally:
            connection.close()

    return call


def https_transport(base_url, key_path, cert_path, ca_path, timeout=10):
    """用设备客户端证书访问控制面；主机名校验关闭，依赖 CA 与证书指纹绑定。"""

    def call(method, path, body=None):
        url = urlparse(base_url)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.load_cert_chain(certfile=cert_path, keyfile=key_path)
        context.load_verify_locations(ca_path)
        context.check_hostname = False
        connection = http.client.HTTPSConnection(
            url.hostname, url.port or 443, context=context, timeout=timeout
        )
        payload = json.dumps(body) if body is not None else None
        headers = {"content-type": "application/json"} if payload else {}
        try:
            connection.request(method, path, body=payload, headers=headers)
            response = connection.getresponse()
            text = response.read().decode("utf-8")
            parsed = json.loads(text) if text else None
            return response.status, parsed
        finally:
            connection.close()

    return call


class AgentClient:
    def __init__(self, transport, host_id, collector_factory, agent_version="0.4.0-stage2", triage_factory=None):
        self.transport = transport
        self.host_id = host_id
        self.collector_factory = collector_factory
        self.triage_factory = triage_factory
        self.agent_version = agent_version

    def _error_kind(self, body):
        if isinstance(body, dict) and isinstance(body.get("error"), dict):
            return body["error"].get("kind") or "http_error"
        return "http_error"

    def claim(self):
        status, body = self.transport("POST", "/api/v1/agent/claim", {"hostId": self.host_id})
        if status == 200:
            return body
        if status == 404:
            return None
        raise AgentError(self._error_kind(body), f"认领失败: HTTP {status}")

    def report(self, task_id, envelope, status, result=None, error_class=None):
        body = {"hostId": self.host_id, "taskId": task_id, "status": status, "envelope": envelope}
        if result is not None:
            body["result"] = result
        if error_class is not None:
            body["errorClass"] = error_class
        http_status, response = self.transport("POST", "/api/v1/agent/report", body)
        if http_status != 200:
            raise AgentError(self._error_kind(response), f"上报失败: HTTP {http_status}")
        return response

    def run_once(self):
        try:
            claimed = self.claim()
        except AgentError as error:
            return {"ok": False, "idle": False, "error_class": error.kind}
        if claimed is None:
            return {"ok": True, "idle": True}

        task = claimed.get("task") or {}
        task_id = claimed.get("taskId") or task.get("taskId")
        envelope = claimed.get("envelope")
        workflow = task.get("workflow") or claimed.get("workflow")
        if workflow == "host-triage":
            try:
                if self.triage_factory is not None:
                    evidence = self.triage_factory(task.get("scope") or {}, self.host_id)
                else:
                    from baseline.triage_agent import collect_triage

                    evidence = collect_triage(task.get("scope") or {}, self.host_id)
            except Exception as error:
                kind = getattr(error, "kind", None) or "invalid_input"
                self.report(task_id, envelope, "failed", error_class=kind)
                return {"ok": False, "idle": False, "error_class": kind}
            self.report(task_id, envelope, "succeeded", result=evidence)
            return {"ok": True, "idle": False, "task_id": task_id, "mode": "triage"}
        if workflow and workflow != "baseline":
            # 其它工作流由对应执行器处理，不能回传基线结果。
            self.report(task_id, envelope, "failed", error_class="unsupported_workflow")
            return {"ok": False, "idle": False, "error_class": "unsupported_workflow"}
        try:
            evidence = self.collector_factory()
            profile = (task.get("scope") or {}).get("profile")
            if profile is not None:
                from baseline.exceptions import validate_profile
                from baseline.rules import RULES

                validate_profile(profile, {rule["id"] for rule in RULES})
            report = evaluate(evidence, profile=profile)
            result = {
                "rules_version": report["rules_version"],
                "platform": {
                    "id": (report.get("platform") or {}).get("id"),
                    "version": (report.get("platform") or {}).get("version"),
                    "eol": report.get("eol", False),
                },
                "counts": report["counts"],
                "findings": [
                    {"rule_id": item["rule_id"], "status": item["status"]}
                    for item in report["findings"][:MAX_FINDINGS_IN_RESULT]
                ],
                "coverage": report.get("coverage"),
                "exceptions": report.get("exceptions"),
            }
            self.report(task_id, envelope, "succeeded", result=result)
            return {
                "ok": True,
                "idle": False,
                "task_id": task_id,
                "counts": report["counts"],
                "eol": report.get("eol", False),
            }
        except Exception as error:  # noqa: BLE001 - 单任务失败需上报而不是静默退出
            try:
                self.report(task_id, envelope, "failed", error_class="internal")
            except AgentError:
                pass
            return {"ok": False, "idle": False, "task_id": task_id, "error_class": getattr(error, "kind", "internal")}
