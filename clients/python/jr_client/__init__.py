"""Just Run v1：在已核准的本机实例上调用一个动作。"""

from __future__ import annotations

import http.client as http
import json
import os
import re
import socket
import time
from contextlib import suppress
from dataclasses import dataclass, field
from enum import StrEnum
from threading import Event, Timer
from typing import Literal, TypeAlias

Json: TypeAlias = "None | bool | int | float | str | list[Json] | dict[str, Json]"
Kind = Literal["input", "authorization", "identity", "version", "protocol", "transport",
               "timeout", "interrupted", "not_found", "conflict", "service", "business"]


class Status(StrEnum):
    QUEUED = "queued"
    RUNNING = "running"
    PAUSED = "paused"
    DONE = "done"
    FAILED = "failed"
    CANCELLED = "cancelled"
    UNCONFIRMED = "unconfirmed"


@dataclass(frozen=True)
class Job:
    address: str
    instance: str
    id: str


@dataclass(frozen=True)
class Receipt:
    job: Job
    status: Status
    result: Json = field(default=None, repr=False)
    task_id: str | None = None
    execution_id: str | None = None


class Error(Exception):
    def __init__(self, kind: Kind, job: Job | None = None, *, status: Status | None = None,
                 http_status: int | None = None):
        self.kind, self.job = kind, job
        self.status, self.http_status = status, http_status
        super().__init__("JR " + kind + (f": {status}" if status else "")
                         + (f" (HTTP {http_status})" if http_status else ""))


_ID = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}")
_ADDRESS = re.compile(r"(?:http://)?(127\.0\.0\.1|localhost|\[::1\]):([1-9][0-9]{0,4})/?")
_LIMIT = 16 * 1024 * 1024


def _check_json(value: Json, depth: int = 0) -> None:
    if depth > 100:
        raise ValueError
    if isinstance(value, dict):
        for key, child in value.items():
            if not isinstance(key, str):
                raise ValueError
            key.encode()
            _check_json(child, depth + 1)
    elif isinstance(value, list):
        for child in value:
            _check_json(child, depth + 1)
    elif isinstance(value, (int, float)):
        if not abs(value) <= 9007199254740991:
            raise ValueError
    elif isinstance(value, str):
        value.encode()
    elif value is not None:
        raise ValueError


def _unique(pairs: list[tuple[str, Json]]) -> dict[str, Json]:
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError
    return obj


def _body(job: Job, action: str, value: Json) -> bytes:
    if (re.fullmatch(r"trigger-[a-f0-9]{64}", job.id)
            or not isinstance(action, str) or not action or action != action.strip()
            or action.startswith("$") or action in ("ref", "merge")):
        raise Error("input", job)
    request = {"run": {"$" + action: value}}
    try:
        _check_json(request)
        data = json.dumps(request, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
        if len(data) <= 1024 * 1024:
            return data
    except (TypeError, ValueError, RecursionError):
        pass
    raise Error("input", job)


class _Response(http.HTTPResponse):
    # http.client 会把 HTTP/1.x 和 0401 归一化成 1.1 和 401，不能据此发出凭据。
    def _read_status(self) -> tuple[str, int, str]:
        line = self.fp.readline(8192)
        if not line:
            raise http.RemoteDisconnected()
        match = re.fullmatch(rb"HTTP/1\.1 ([1-9][0-9]{2})(?: ([^\r\n]*))?\r\n", line)
        if not match:
            raise ValueError
        return "HTTP/1.1", int(match[1]), (match[2] or b"").decode("latin-1")


def _read_chunks(res: http.HTTPResponse) -> bytearray:
    # http.client 会跳过任意两字节分隔符，并接受零块后直接 EOF。JR 不用扩展或尾字段。
    data = bytearray()
    while True:
        line = res.fp.readline(8192)
        if not re.fullmatch(rb"[0-9A-Fa-f]+\r\n", line):
            raise ValueError
        size = int(line, 16)
        if size > _LIMIT - len(data):
            raise ValueError
        chunk = res.fp.read(size)
        if len(chunk) != size or res.fp.read(2) != b"\r\n":
            raise ValueError
        if size == 0:
            return data
        data.extend(chunk)


def _response(conn: http.HTTPConnection, job: Job, *, probe: bool = False) -> dict[str, Json]:
    with conn.getresponse() as res:
        code = res.status
        if (res.version != 11 or res.headers.defects or res.getheader("X-Just-Run") != "1"
                or len(res.headers.get_all("Content-Type", [])) != 1
                or res.getheader("Content-Type", "").split(";")[0].strip().lower() != "application/json"
                or res.getheader("Content-Encoding") is not None):
            raise Error("protocol", job, http_status=code)
        instances = res.headers.get_all("X-Just-Run-Instance", [])
        if len(instances) > 1 or (probe and code == 401 and not instances):
            raise Error("protocol", job, http_status=code)
        if instances and instances[0].strip(" \t") != job.instance:
            raise Error("identity", job, http_status=code)
        if res.chunked:
            if "Content-Length" in res.headers or res.getheader("Transfer-Encoding", "").lower() != "chunked":
                raise Error("protocol", job, http_status=code)
            data = _read_chunks(res)
        else:
            # http.client 接受带符号的长度，并只使用多个同名头中的第一个。
            if ("Transfer-Encoding" in res.headers or res.length is None or res.length > _LIMIT
                    or not re.fullmatch(r"[0-9]+", res.getheader("Content-Length", "").strip(" \t"))):
                raise Error("protocol", job, http_status=code)
            data = res.read()
        value = json.loads(data.decode("utf-8"), object_pairs_hook=_unique)
        _check_json(value)
        if not isinstance(value, dict):
            raise Error("protocol", job, http_status=code)
        if code == 200:
            if probe:
                raise Error("authorization", job, http_status=code)
            return value
        if not isinstance(value.get("error"), str):
            raise Error("protocol", job, http_status=code)
        if probe and code == 401:
            return value
        kinds: dict[int, Kind] = {
            400: "input", 401: "authorization", 403: "authorization", 404: "not_found",
            409: "conflict", 412: "identity", 413: "input", 415: "input",
        }
        raise Error(kinds.get(code, "service" if 500 <= code < 600 else "protocol"),
                    job, http_status=code)


def _receipt(job: Job, data: dict[str, Json], action: str | None, *, require_identity: bool) -> Receipt:
    items = data.get("items")
    if (data.get("id") != job.id or not isinstance(items, list) or len(items) != 1
            or not isinstance(items[0], dict) or items[0].get("id") != "default"):
        raise Error("protocol", job)
    item = items[0]
    status = Status(data.get("status"))
    if (item.get("status") != status or ("error" in item and not isinstance(item["error"], str))
            or (status == Status.DONE and "result" not in item)):
        raise Error("protocol", job)
    if action is not None and item.get("action", action) != action:
        raise Error("identity", job)
    result = item.get("result") if status == Status.DONE else None
    if not require_identity and "taskId" not in item and "executionId" not in item:
        return Receipt(job, status, result)
    task_id, execution_id = item.get("taskId"), item.get("executionId")
    if (not isinstance(task_id, str) or not _ID.fullmatch(task_id)
            or not isinstance(execution_id, str) or not _ID.fullmatch(execution_id)):
        raise Error("protocol", job)
    return Receipt(job, status, result, task_id=task_id, execution_id=execution_id)


@dataclass(frozen=True)
class Client:
    address: str
    instance: str
    token_env: str | None = None
    timeout: float = 15

    def __post_init__(self) -> None:
        match = isinstance(self.address, str) and _ADDRESS.fullmatch(self.address)
        if (not match or int(match[2]) > 65535 or not isinstance(self.instance, str)
                or not _ID.fullmatch(self.instance) or type(self.timeout) not in (int, float)
                or not 0 < self.timeout <= 86400):
            raise Error("input")
        if self.token_env is not None and (not isinstance(self.token_env, str)
                or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", self.token_env)):
            raise Error("input")
        host = "127.0.0.1" if match[1] == "localhost" else match[1]
        object.__setattr__(self, "address", host + ":" + match[2])

    def _job(self, id: str) -> Job:
        if not isinstance(id, str) or not _ID.fullmatch(id):
            raise Error("input")
        return Job(self.address, self.instance, id)

    def _exchange(self, job: Job, deadline: float, data: bytes | None = None,
                  action: str | None = None) -> Receipt:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise Error("timeout", job)
        headers = {}
        if self.token_env is not None:
            token = os.environ.get(self.token_env, "")
            if not re.fullmatch("[!-~]+", token):
                raise Error("authorization", job)
            headers["Authorization"] = "Bearer " + token

        # 一次检查与作业请求共用一个 TCP 连接，禁止 http.client 自动重连。
        conn = http.HTTPConnection(self.address, timeout=remaining)
        conn.response_class = _Response
        conn.auto_open = False
        expired = False
        try:
            conn.connect()
            sock = conn.sock
            assert sock is not None

            def expire() -> None:
                # Windows 的单调时钟读数可能还没跨过下一刻度，记下主动断开的原因。
                nonlocal expired
                expired = True
                with suppress(OSError):
                    sock.shutdown(socket.SHUT_RDWR)

            timer = Timer(max(0, deadline - time.monotonic()), expire)
            timer.start()
            try:
                if headers:
                    conn.request("GET", "/health")
                    _response(conn, job, probe=True)
                conn.request("GET", "/health", headers=headers)
                health = _response(conn, job)
                if (type(health.get("version")) is not int or not isinstance(health.get("admin"), bool)
                        or not isinstance(health.get("instance"), str)):
                    raise Error("protocol", job)
                if health.get("service") != "just-run" or health["instance"] != self.instance:
                    raise Error("identity", job)
                if health["version"] != 1:
                    raise Error("version", job)
                if expired or time.monotonic() >= deadline:
                    raise Error("timeout", job)
                headers["X-Just-Run-Instance"] = self.instance
                if data is not None:
                    headers["Content-Type"] = "application/json"
                conn.request("GET" if data is None else "PUT", "/jobs/" + job.id, data, headers)
                control = health.get("executionControl")
                receipt = _receipt(job, _response(conn, job), action,
                                   require_identity=type(control) is int and control == 1)
                if expired or time.monotonic() >= deadline:
                    raise Error("timeout", job)
                return receipt
            finally:
                timer.cancel()
        except Error:
            if not expired and time.monotonic() < deadline:
                raise
            reason: Kind = "timeout"
        except TimeoutError:
            reason = "timeout"
        except (OSError, http.NotConnected):
            reason = "transport"
        except (ValueError, RecursionError, http.HTTPException):
            reason = "protocol"
        finally:
            conn.close()
        # 不转发解析器、HTTP 库或服务返回的异常原文。
        raise Error("timeout" if expired or time.monotonic() >= deadline else reason, job)

    def _submit(self, id: str, action: str, value: Json, deadline: float) -> Receipt:
        job = self._job(id)
        return self._exchange(job, deadline, _body(job, action, value), action)

    def submit(self, id: str, action: str, value: Json) -> Receipt:
        return self._submit(id, action, value, time.monotonic() + self.timeout)

    def query(self, id: str) -> Receipt:
        return self._exchange(self._job(id), time.monotonic() + self.timeout)

    def _poll(self, job: Job, deadline: float, *, cancel: Event | None = None,
              action: str | None = None, previous: Receipt | None = None) -> Receipt:
        while True:
            if cancel is not None and cancel.is_set():
                raise Error("interrupted", job)
            receipt = self._exchange(job, deadline, action=action)
            if (previous is not None and previous.execution_id is not None
                    and (receipt.execution_id != previous.execution_id or receipt.task_id != previous.task_id)):
                raise Error("identity", job)
            if receipt.status not in (Status.QUEUED, Status.RUNNING):
                return receipt
            previous = receipt
            delay = max(0, min(0.25, deadline - time.monotonic()))
            if cancel is None:
                time.sleep(delay)
            else:
                cancel.wait(delay)

    def wait(self, id: str, *, cancel: Event | None = None) -> Receipt:
        job = self._job(id)
        if cancel is not None and not isinstance(cancel, Event):
            raise Error("input", job)
        return self._poll(job, time.monotonic() + self.timeout, cancel=cancel)

    def call(self, id: str, action: str, value: Json) -> Json:
        deadline = time.monotonic() + self.timeout
        receipt = self._submit(id, action, value, deadline)
        if receipt.status in (Status.QUEUED, Status.RUNNING):
            receipt = self._poll(receipt.job, deadline, action=action, previous=receipt)
        if receipt.status != Status.DONE:
            raise Error("business", receipt.job, status=receipt.status)
        return receipt.result
