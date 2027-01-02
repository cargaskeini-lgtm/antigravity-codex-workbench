#!/usr/bin/env python3
"""Antigravity (Gemini 4) -> Codex CLI (ChatGPT Plus) worker dispatcher v2.

核心能力：
1. 自动定位最新版 Codex 可执行文件（兼容 Windows Store 自动更新）。
2. 运行期硬门禁：按 ANTIGRAVITY_CONVERSATION_ID 核对当前对话开关，未开启拒绝启动。
3. 智能超时策略：按思考档位自动适配硬上限（medium 600s / high 1200s / xhigh&ultra 1800s），
   搭配空闲卡死超时（默认 300s 无任何新事件才判定卡死），避免活跃改代码时被误杀。
4. 流式解析 `codex exec --json` + 同步 rollout 日志真实 Token / 缓存命中 / tok/s，
   实时落盘到 `runs/`，并支持面板一键安全中止（`cancelled`）。
5. 超时/限流/失败时完整保留并返回 `session_id`、`files_touched`、`git_snapshot` 与阶段摘要，
   便于主控无缝 `resume` 续跑或精准接管，绝不丢失现场。
"""

from __future__ import annotations

import argparse
from datetime import datetime
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any

SKILL_DIR = Path(__file__).resolve().parent.parent
PLUGIN_ROOT = SKILL_DIR.parent.parent
DEFAULT_SCHEMA = SKILL_DIR / "resources" / "worker_output_schema.json"

EFFORT_DEFAULT_TIMEOUTS: dict[str, int] = {
    "none": 300,
    "minimal": 360,
    "low": 480,
    "medium": 720,
    "high": 1200,
    "xhigh": 1800,
    "max": 2100,
    "ultra": 2400,
    "persistent": 3600,
}

EFFORT_DEFAULT_IDLE_TIMEOUTS: dict[str, int] = {
    "none": 240,
    "minimal": 300,
    "low": 300,
    "medium": 360,
    "high": 360,
    "xhigh": 420,
    "max": 480,
    "ultra": 480,
    "persistent": 600,
}

EFFORT_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")

EXECUTION_ENVELOPE = """[ORCHESTRATOR EXECUTION MANDATE]
You are the implementation worker for an authorized task. Work only within the assigned boundaries. Preserve existing user changes. Do not delegate, grant yourself permissions, publish, spend money or access unrelated data. Stop on missing authorization. Complete the requested deliverables and checks directly, report concrete evidence, assumptions and blockers, and leave acceptance to Gemini.
[TASK SPECIFICATION]
"""

UUID_RE = re.compile(
    r"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b"
)
ANSI_RE = re.compile(r"\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-9;?]*[ -/]*[@-~]|[@-Z\\-_])")
PS_WRAPPER_RE = re.compile(
    r'^"?[^"]*?(?:powershell|pwsh)(?:\.exe)?"?\s+(?:-\w+\s+)*-Command\s+[\'"]?(.*?)[\'"]?$',
    flags=re.IGNORECASE | re.DOTALL,
)
CMD_WRAPPER_RE = re.compile(
    r'^"?[^"]*?cmd(?:\.exe)?"?\s+/[cCkK]\s+(.*)$',
    flags=re.IGNORECASE | re.DOTALL,
)
RATE_LIMIT_RE = re.compile(
    r"usage limit|rate[_\s-]?limit|quota|too many requests|429|try again at",
    flags=re.IGNORECASE,
)


def _creation_flags() -> int:
    if sys.platform == "win32":
        return getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
    return 0


def _resolve_data_dir() -> Path:
    candidates = [
        os.environ.get("PLUGIN_DATA"),
        str(Path.home() / ".gemini" / "antigravity" / "plugin_data" / "local-codex"),
        str(PLUGIN_ROOT / ".state"),
    ]
    for raw in candidates:
        if raw and raw.strip() and "${PLUGIN_DATA}" not in raw:
            d = Path(raw.strip()).expanduser().resolve()
            d.mkdir(parents=True, exist_ok=True)
            return d
    fallback = PLUGIN_ROOT / ".state"
    fallback.mkdir(parents=True, exist_ok=True)
    return fallback


def _resolve_runs_dir() -> Path:
    d = _resolve_data_dir() / "runs"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _is_conversation_enabled(conv_id: str) -> bool:
    """运行期硬门禁：检查当前对话在 settings.json 中是否确实开启了力工开关。"""
    if not conv_id:
        return True
    sf = _resolve_data_dir() / "settings.json"
    if not sf.is_file():
        return False
    try:
        raw = json.loads(sf.read_text(encoding="utf-8"))
    except Exception:
        return False
    if not isinstance(raw, dict):
        return False
    if raw.get("version") != 2 and "conversations" not in raw:
        return False
    convs = raw.get("conversations")
    if isinstance(convs, dict) and isinstance(convs.get(conv_id), dict):
        return convs[conv_id].get("enabled") is True
    return False


def _atomic_write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    try:
        tmp.replace(path)
    except OSError:
        try:
            path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        finally:
            tmp.unlink(missing_ok=True)


def _clean_ansi(text: str) -> str:
    if not text:
        return ""
    cleaned = ANSI_RE.sub("", text)
    return cleaned.replace("\r\n", "\n").replace("\r", "\n").strip()


def _shorten(text: str, limit: int = 180) -> str:
    s = re.sub(r"\s+", " ", (text or "")).strip()
    if len(s) <= limit:
        return s
    return s[: limit - 1] + "…"


def _clean_command_display(raw_cmd: str) -> str:
    s = (raw_cmd or "").strip()
    m = PS_WRAPPER_RE.match(s)
    if m:
        s = m.group(1).strip()
    else:
        m2 = CMD_WRAPPER_RE.match(s)
        if m2:
            s = m2.group(1).strip()
    return _shorten(s, 160)


def _extract_task_title(task_text: str, explicit_title: str | None = None) -> str:
    if explicit_title and explicit_title.strip():
        return _shorten(explicit_title.strip(), 72)
    lines = [ln.strip() for ln in (task_text or "").splitlines() if ln.strip()]
    for i, ln in enumerate(lines):
        if re.match(r"^#+\s*(goal|目标|任务)\b", ln, flags=re.IGNORECASE):
            if i + 1 < len(lines):
                return _shorten(re.sub(r"^[-*•\d.)\s]+", "", lines[i + 1]), 72)
    for ln in lines:
        if not ln.startswith("#") and not ln.startswith("["):
            return _shorten(re.sub(r"^[-*•\d.)\s]+", "", ln), 72)
    return "Codex 力工执行任务"


def _parse_iso_ts(raw: Any) -> float | None:
    if not isinstance(raw, str) or not raw:
        return None
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00")).timestamp()
    except Exception:
        return None


TOKEN_FIELDS = {
    "input_tokens": "input_tokens",
    "cached_tokens": "cached_input_tokens",
    "output_tokens": "output_tokens",
    "reasoning_tokens": "reasoning_output_tokens",
}


def _usage_counts(usage: Any) -> dict[str, int]:
    if not isinstance(usage, dict):
        return {}
    return {key: usage[field] for key, field in TOKEN_FIELDS.items()
            if type(usage.get(field)) is int and usage[field] >= 0}


def _sync_live_usage_from_rollout(
    session_id: str | None, cached_path: Path | None = None, *,
    since: float | None = None, baseline: dict[str, int] | None = None,
) -> tuple[Path | None, dict[str, Any] | None]:
    """续跑只计本轮新增用量。保留启动前的累计基线，以免它滑出尾部读取窗口。"""
    if not session_id or len(session_id) < 8:
        return cached_path, None
    target = cached_path if (cached_path and cached_path.is_file()) else None
    if target is None:
        sessions_dir = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex") / "sessions"
        if not sessions_dir.is_dir():
            return None, None
        try:
            for p in sorted(sessions_dir.rglob(f"*{session_id}*.jsonl"), key=lambda x: x.stat().st_mtime, reverse=True):
                target = p
                break
        except Exception:
            return None, None
    if target is None:
        return None, None

    try:
        size = target.stat().st_size
        with target.open("rb") as fp:
            if size > 524288:
                fp.seek(size - 524288)
            chunk = fp.read().decode("utf-8", errors="replace")
    except OSError:
        return target, None

    req_start: float | None = None
    last_speed: float | None = None
    last_info: dict[str, Any] | None = None
    for line in chunk.splitlines():
        if not line or line[0] != "{":
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(obj, dict):
            continue
        ts = _parse_iso_ts(obj.get("timestamp"))
        otype = obj.get("type")
        payload = obj.get("payload")
        ptype = payload.get("type") if isinstance(payload, dict) else None
        if since is not None and (ts is None or ts < since):
            if ts is not None and otype == "event_msg" and ptype == "token_count" and baseline is not None:
                info = payload.get("info")
                if isinstance(info, dict):
                    prior = _usage_counts(info.get("total_token_usage"))
                    if prior:
                        baseline.clear()
                        baseline.update(prior)
            continue
        if otype == "event_msg" and ptype == "task_started":
            req_start = ts
        elif otype == "response_item" and ptype == "custom_tool_call_output":
            req_start = ts
        elif otype == "token_usage_record" and isinstance(payload, dict):
            out_tok = _usage_counts(payload.get("usage")).get("output_tokens", 0)
            if ts is not None and req_start is not None and out_tok > 0:
                dt = ts - req_start
                if 0.15 <= dt <= 300.0:
                    last_speed = round(out_tok / dt, 1)
            if ts is not None:
                req_start = ts
        elif otype == "event_msg" and ptype == "token_count" and isinstance(payload, dict):
            if isinstance(payload.get("info"), dict):
                last_info = payload["info"]

    if not last_info:
        return target, None

    counts = _usage_counts(last_info.get("total_token_usage"))
    if since is not None:
        # A lone cumulative total cannot be attributed to a resumed turn.
        counts = {k: n - baseline[k] for k, n in counts.items()
                  if baseline and k in baseline and n >= baseline[k]}
    lu = _usage_counts(last_info.get("last_token_usage"))
    t_in = counts.get("input_tokens", 0)
    t_cached = counts.get("cached_tokens", 0)
    l_in = lu.get("input_tokens", 0)
    l_cached = lu.get("cached_tokens", 0)
    ctx_win = last_info.get("model_context_window")
    if type(ctx_win) is not int:
        ctx_win = 0
    return target, {
        **counts,
        "tok_per_sec": last_speed,
        "cache_hit_rate": round((l_cached / l_in) * 100.0, 1) if l_in > 0 else (round((t_cached / t_in) * 100.0, 1) if t_in > 0 else None),
        "context_percent": round((l_in / ctx_win) * 100.0, 1) if ctx_win > 0 and l_in > 0 else None,
    }


def _kill_process_tree(proc: subprocess.Popen[str]) -> None:
    if proc.poll() is not None:
        return
    if sys.platform == "win32":
        try:
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                capture_output=True,
                timeout=8,
                shell=False,
                creationflags=_creation_flags(),
                check=True,
            )
            proc.wait(timeout=3)
            return
        except Exception:
            pass
    try:
        proc.terminate()
        proc.wait(timeout=3)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


class RunTracker:
    """实时追踪单次 Codex 执行过程并原子同步至共享目录 runs/。"""

    def __init__(
        self,
        *,
        title: str,
        cwd: str,
        model: str,
        effort: str,
        sandbox: str,
        worktree: bool,
        is_resume: bool,
        conversation_id: str = "",
        session_id: str | None = None,
    ) -> None:
        self.runs_dir = _resolve_runs_dir()
        ts_str = time.strftime("%Y%m%d_%H%M%S")
        requested_id = os.getenv("LOCAL_CODEX_RUN_ID", "")
        self.run_id = requested_id if re.fullmatch(r"run_[0-9]{8}_[0-9]{6}_[a-f0-9]{6}", requested_id) else f"run_{ts_str}_{uuid.uuid4().hex[:6]}"
        self.run_file = self.runs_dir / f"{self.run_id}.json"
        self.index_file = self.runs_dir / "index.json"
        self.cancel_flag_file = self.runs_dir / f"{self.run_id}.cancel"
        self.start_mono = time.monotonic()
        self.started_epoch = time.time()
        self.last_activity_mono = self.start_mono
        self._last_flush = 0.0
        self._last_rollout_sync = 0.0
        self._rollout_path: Path | None = None
        self._rollout_baseline: dict[str, int] = {}
        self._turn_usage: dict[str, int] = {}
        self._metrics_lock = threading.Lock()
        self._item_index: dict[str, int] = {}
        self.command_checks = []
        self.last_agent_text: str = ""
        self.child_pid: int | None = None

        self.state: dict[str, Any] = {
            "run_id": self.run_id,
            "conversation_id": conversation_id,
            "pid": os.getpid(),
            "child_pid": None,
            "session_id": session_id,
            "title": title,
            "status": "running",
            "phase": "正在启动 Codex",
            "current_detail": f"目录: {cwd}",
            "cwd": cwd,
            "model": model,
            "effort": effort,
            "sandbox": sandbox,
            "worktree": worktree,
            "is_resume": is_resume,
            "started_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "started_epoch": self.started_epoch,
            "updated_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
            "finished_at": None,
            "elapsed_sec": 0.0,
            "stats": {
                "steps": 0,
                "commands": 0,
                "files_changed": 0,
                "input_tokens": 0,
                "cached_tokens": 0,
                "output_tokens": 0,
                "reasoning_tokens": 0,
                "usage_source": "unavailable",
                "tok_per_sec": None,
                "cache_hit_rate": None,
                "context_percent": None,
            },
            "files_touched": [],
            "timeline": [],
            "summary": "",
            "verification": [],
            "blockers": [],
            "git_snapshot": None,
        }
        self.add_event("system", "已启动 Codex 力工", f"{model} · {effort} · {sandbox}", status="completed")
        self.flush(force=True)

    def is_cancel_requested(self) -> bool:
        return self.cancel_flag_file.is_file()

    def set_child_pid(self, pid: int) -> None:
        self.child_pid = pid
        self.state["child_pid"] = pid
        self.flush(force=True)

    def _now_hms(self) -> str:
        return time.strftime("%H:%M:%S")

    def sync_rollout_metrics(self, *, force: bool = False) -> None:
        # Both the watchdog and the stdout reader update this tracker.
        with self._metrics_lock:
            self._update_metrics(force)

    def _update_metrics(self, force: bool) -> None:
        now = time.monotonic()
        if not force and (now - self._last_rollout_sync) < 2.5:
            return
        self._last_rollout_sync = now
        resumed = self.state["is_resume"]
        self._rollout_path, live = _sync_live_usage_from_rollout(
            self.state.get("session_id"), self._rollout_path,
            since=self.started_epoch if resumed else None, baseline=self._rollout_baseline,
        )
        st = self.state["stats"]
        if live:
            for k in TOKEN_FIELDS:
                if k in live and k not in self._turn_usage:
                    st[k] = live[k]
            if "input_tokens" in live and "output_tokens" in live:
                st["usage_source"] = "rollout_delta" if resumed else "rollout"
            for k in ("tok_per_sec", "cache_hit_rate", "context_percent"):
                if live.get(k) is not None:
                    st[k] = live[k]
        # Terminal CLI counters take precedence even when zero, including on
        # the forced sync in finish() and any late watchdog refresh.
        if self._turn_usage:
            st.update(self._turn_usage)
            st["usage_source"] = ("turn.completed" if "input_tokens" in self._turn_usage
                                  and "output_tokens" in self._turn_usage else "partial")

    def add_event(
        self,
        kind: str,
        title: str,
        detail: str = "",
        *,
        status: str = "completed",
        item_id: str | None = None,
        exit_code: int | None = None,
    ) -> None:
        entry: dict[str, Any] = {
            "ts": self._now_hms(),
            "elapsed": round(time.monotonic() - self.start_mono, 1),
            "kind": kind,
            "title": _shorten(title, 140),
            "detail": detail[:1200].strip() if detail else "",
            "status": status,
        }
        if exit_code is not None:
            entry["exit_code"] = exit_code

        tl: list[dict[str, Any]] = self.state["timeline"]
        if item_id and item_id in self._item_index:
            idx = self._item_index[item_id]
            if 0 <= idx < len(tl):
                tl[idx] = entry
                return

        tl.append(entry)
        if len(tl) > 80:
            del tl[: len(tl) - 80]
            self._item_index = {
                k: v - 1 for k, v in self._item_index.items() if v - 1 >= 0
            }
        if item_id:
            self._item_index[item_id] = len(tl) - 1

    def _record_file(self, path: str, kind: str = "update") -> None:
        if not path:
            return
        files: list[dict[str, str]] = self.state["files_touched"]
        for f in files:
            if f["path"] == path:
                f["kind"] = kind
                return
        files.append({"path": path, "kind": kind})
        self.state["stats"]["files_changed"] = len(files)

    def handle_event(self, evt: dict[str, Any]) -> None:
        self.last_activity_mono = time.monotonic()
        etype = str(evt.get("type") or "")

        for key in ("thread_id", "session_id", "conversation_id"):
            val = evt.get(key)
            if isinstance(val, str) and val and not self.state["session_id"]:
                self.state["session_id"] = val

        if etype == "thread.started":
            if evt.get("thread_id"):
                self.state["session_id"] = evt["thread_id"]
            self.state["phase"] = "已建立会话"
            self.state["current_detail"] = f"Session: {(self.state['session_id'] or '')[:8]}"
            self.flush(force=True)
            return

        if etype == "turn.started":
            self.state["phase"] = "深度思考中"
            self.state["current_detail"] = "分析任务需求与代码上下文..."
            self.add_event("reasoning", "开始分析任务与上下文", "", status="running", item_id="__turn_think")
            self.flush(force=True)
            return

        if etype in ("item.started", "item.updated", "item.completed"):
            item = evt.get("item")
            if not isinstance(item, dict):
                return
            item_id = str(item.get("id") or "")
            itype = str(item.get("type") or "")
            done = etype == "item.completed" or item.get("status") == "completed"

            if itype == "reasoning":
                text = _clean_ansi(str(item.get("text") or item.get("summary") or ""))
                self.state["phase"] = "深度思考中"
                self.state["current_detail"] = _shorten(text, 120) if text else "正在推理方案..."
                if text or done:
                    self.add_event(
                        "reasoning",
                        "推理思考",
                        text or "完成阶段推理",
                        status="completed" if done else "running",
                        item_id=item_id or "__turn_think",
                    )
                self.sync_rollout_metrics()
                self.flush()
                return

            if itype == "command_execution":
                raw_command = str(item.get("command") or "")
                cmd_display = _clean_command_display(raw_command)
                exit_code = item.get("exit_code")
                out = _clean_ansi(str(item.get("aggregated_output") or ""))
                if not done:
                    self.state["phase"] = "执行命令"
                    self.state["current_detail"] = cmd_display
                    self.add_event("command", f"运行命令: {cmd_display}", "", status="running", item_id=item_id)
                else:
                    if os.environ.get("LOCAL_CODEX_RUN_ID"):
                        self.command_checks.append({"command": raw_command, "exit_code": exit_code})
                        self.command_checks = self.command_checks[-100:]
                    self.state["stats"]["commands"] += 1
                    self.state["stats"]["steps"] += 1
                    ok = exit_code in (0, None)
                    self.state["phase"] = "分析命令输出"
                    self.state["current_detail"] = cmd_display
                    self.add_event(
                        "command",
                        f"命令完成: {cmd_display}",
                        out,
                        status="completed" if ok else "error",
                        item_id=item_id,
                        exit_code=exit_code if isinstance(exit_code, int) else None,
                    )
                self.sync_rollout_metrics()
                self.flush(force=True)
                return

            if itype in ("file_change", "file_edit", "patch_apply"):
                changes = item.get("changes") or []
                paths: list[str] = []
                if isinstance(changes, list):
                    for ch in changes:
                        if isinstance(ch, dict):
                            p = str(ch.get("path") or ch.get("file") or "")
                            k = str(ch.get("kind") or ch.get("type") or "update")
                            if p:
                                self._record_file(p, k)
                                paths.append(f"{k}: {p}")
                single_path = str(item.get("path") or "")
                if single_path:
                    self._record_file(single_path, "update")
                    paths.append(single_path)
                self.state["phase"] = "修改文件"
                detail = "\n".join(paths) if paths else "应用代码变更"
                self.state["current_detail"] = _shorten(" · ".join(paths) if paths else detail, 120)
                if done:
                    self.state["stats"]["steps"] += 1
                self.add_event(
                    "file",
                    f"编辑文件 ({len(paths) or 1})",
                    detail,
                    status="completed" if done else "running",
                    item_id=item_id,
                )
                self.sync_rollout_metrics()
                self.flush(force=True)
                return

            if itype in ("mcp_tool_call", "web_search", "tool_call"):
                tname = str(item.get("tool") or item.get("name") or itype)
                query = str(item.get("query") or item.get("arguments") or "")
                self.state["phase"] = "调用工具"
                self.state["current_detail"] = _shorten(f"{tname} {query}".strip(), 120)
                if done:
                    self.state["stats"]["steps"] += 1
                self.add_event(
                    "tool",
                    f"工具调用: {tname}",
                    query,
                    status="completed" if done else "running",
                    item_id=item_id,
                )
                self.sync_rollout_metrics()
                self.flush(force=True)
                return

            if itype == "agent_message":
                text = _clean_ansi(str(item.get("text") or ""))
                if text:
                    self.last_agent_text = text
                preview = text
                try:
                    parsed = json.loads(text)
                    if isinstance(parsed, dict) and parsed.get("summary"):
                        preview = str(parsed["summary"])
                except Exception:
                    pass
                self.state["phase"] = "整理交卷结果"
                self.state["current_detail"] = _shorten(preview, 120)
                self.add_event("message", "生成交付结果", preview, status="completed", item_id=item_id)
                self.sync_rollout_metrics()
                self.flush(force=True)
                return

        if etype == "turn.completed":
            self._turn_usage = _usage_counts(evt.get("usage"))
            self.sync_rollout_metrics(force=True)
            self.state["phase"] = "等待验收"
            self.state["current_detail"] = "Codex 已完成本轮执行"
            self.flush(force=True)
            return

        if etype in ("error", "turn.failed"):
            msg = str(evt.get("message") or evt.get("error") or "执行异常")
            is_rl = bool(RATE_LIMIT_RE.search(msg))
            self.state["phase"] = "订阅额度已达上限" if is_rl else "执行出错"
            self.state["current_detail"] = _shorten(msg, 140)
            self.add_event("error", "额度受限" if is_rl else "执行异常", msg, status="error")
            self.sync_rollout_metrics(force=True)
            self.flush(force=True)

    def finish(
        self,
        *,
        status: str,
        summary: str = "",
        changed_files: list[str] | None = None,
        verification: list[dict[str, Any]] | None = None,
        blockers: list[str] | None = None,
        git_snapshot: dict[str, Any] | None = None,
    ) -> None:
        self.sync_rollout_metrics(force=True)
        self.state["status"] = status
        self.state["finished_at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
        self.state["elapsed_sec"] = round(time.monotonic() - self.start_mono, 1)
        phase_map = {
            "completed": "已完成",
            "partial": "部分完成",
            "blocked": "遇到阻塞",
            "timeout": "执行超时",
            "rate_limited": "订阅额度已达上限",
            "cancelled": "已手动停止",
            "failed": "执行失败",
        }
        self.state["phase"] = phase_map.get(status, "已结束")

        if summary:
            self.state["summary"] = summary
            self.state["current_detail"] = _shorten(summary, 140)
        if changed_files:
            for p in changed_files:
                self._record_file(str(p), "modified")
        if verification:
            self.state["verification"] = verification
        if blockers:
            self.state["blockers"] = blockers
        if git_snapshot is not None:
            self.state["git_snapshot"] = git_snapshot

        for ev in self.state["timeline"]:
            if ev.get("status") == "running":
                ev["status"] = "completed" if status in ("completed", "partial") else "error"

        self.cancel_flag_file.unlink(missing_ok=True)
        self.flush(force=True)

    def flush(self, *, force: bool = False) -> None:
        now = time.monotonic()
        if not force and (now - self._last_flush) < 0.25:
            return
        self._last_flush = now
        self.state["updated_at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
        self.state["elapsed_sec"] = round(now - self.start_mono, 1)
        try:
            _atomic_write_json(self.run_file, self.state)
            self._update_index()
        except Exception:
            pass

    def _update_index(self) -> None:
        # Serialize overlapping worker updates on Windows.
        if sys.platform != "win32":
            return self._update_index_locked()
        import msvcrt
        with (self.runs_dir / "index.lock").open("a+b") as lock:
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
            try:
                self._update_index_locked()
            finally:
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)

    def _update_index_locked(self) -> None:
        items: list[dict[str, Any]] = []
        if self.index_file.is_file():
            try:
                loaded = json.loads(self.index_file.read_text(encoding="utf-8"))
                if isinstance(loaded, list):
                    items = [x for x in loaded if isinstance(x, dict)]
            except Exception:
                items = []

        summary_row = {
            "run_id": self.run_id,
            "conversation_id": self.state.get("conversation_id", ""),
            "pid": self.state["pid"],
            "child_pid": self.state.get("child_pid"),
            "session_id": self.state["session_id"],
            "title": self.state["title"],
            "status": self.state["status"],
            "phase": self.state["phase"],
            "current_detail": self.state["current_detail"],
            "cwd": self.state["cwd"],
            "model": self.state["model"],
            "effort": self.state["effort"],
            "sandbox": self.state["sandbox"],
            "started_at": self.state["started_at"],
            "started_epoch": self.state["started_epoch"],
            "updated_at": self.state["updated_at"],
            "finished_at": self.state["finished_at"],
            "elapsed_sec": self.state["elapsed_sec"],
            "stats": self.state["stats"],
            "summary": self.state["summary"],
            "files_count": len(self.state["files_touched"]),
            "recent_events": self.state["timeline"][-5:],
        }

        items = [x for x in items if x.get("run_id") != self.run_id]
        items.insert(0, summary_row)
        overflow = items[40:]
        items = items[:40]
        _atomic_write_json(self.index_file, items)
        for old in overflow:
            old_id = old.get("run_id")
            if isinstance(old_id, str) and re.fullmatch(r"run_[0-9]{8}_[0-9]{6}_[a-f0-9]{6}", old_id) and old.get("status") != "running":
                (self.runs_dir / f"{old_id}.json").unlink(missing_ok=True)
                (self.runs_dir / f"{old_id}.cancel").unlink(missing_ok=True)


def _find_codex_via_registry() -> str | None:
    if sys.platform != "win32":
        return None
    try:
        import winreg

        base = r"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages"
        candidates: list[tuple[str, str]] = []
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, base) as key:
            i = 0
            while True:
                try:
                    subname = winreg.EnumKey(key, i)
                    i += 1
                except OSError:
                    break
                if not subname.startswith("OpenAI.Codex_"):
                    continue
                try:
                    with winreg.OpenKey(key, subname) as subkey:
                        root, _ = winreg.QueryValueEx(subkey, "PackageRootFolder")
                        exe = os.path.join(root, "app", "resources", "codex.exe")
                        if os.path.isfile(exe):
                            candidates.append((subname, exe))
                except OSError:
                    continue
        if candidates:
            candidates.sort(key=lambda item: item[0], reverse=True)
            return candidates[0][1]
    except Exception:
        return None
    return None


def find_codex_binary() -> str:
    env_override = os.environ.get("CODEX_BIN")
    if env_override and os.path.isfile(env_override):
        return env_override

    reg_hit = _find_codex_via_registry()
    if reg_hit:
        return reg_hit

    for name in ("codex.exe", "codex.cmd", "codex"):
        which = shutil.which(name)
        if which:
            return which

    home = Path.home()
    vs_matches = sorted(
        glob.glob(str(home / ".vscode" / "extensions" / "openai.chatgpt-*" / "bin" / "*" / "codex.exe")),
        reverse=True,
    )
    for match in vs_matches:
        if os.path.isfile(match):
            return match

    raise FileNotFoundError(
        "未找到 codex.exe。请确认已安装 OpenAI Codex App 或运行 `npm install -g @openai/codex`，"
        "或通过环境变量 CODEX_BIN 指定路径。"
    )


def _run_subprocess(
    cmd: list[str],
    *,
    cwd: str | None = None,
    input_text: str | None = None,
    timeout: int | None = None,
) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    env.setdefault("PYTHONIOENCODING", "utf-8")
    return subprocess.run(
        cmd,
        cwd=cwd,
        input=input_text,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        shell=False,
        creationflags=_creation_flags(),
        env=env,
    )


def _git_status_summary(cwd: str) -> dict[str, Any] | None:
    git_bin = shutil.which("git")
    if not git_bin:
        return None
    check = _run_subprocess([git_bin, "rev-parse", "--is-inside-work-tree"], cwd=cwd, timeout=10)
    if check.returncode != 0 or check.stdout.strip().lower() != "true":
        return None
    scope = json.loads(os.environ.get("LOCAL_CODEX_SCOPE", "[]"))
    paths = ["--"] + [str(part) for part in scope] if scope else []
    status = _run_subprocess([git_bin, "--literal-pathspecs", "status", "--short", *paths], cwd=cwd, timeout=15)
    diff_stat = _run_subprocess([git_bin, "--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--stat", *paths], cwd=cwd, timeout=15)
    return {
        "status_short": [line for line in status.stdout.splitlines() if line.strip()],
        "diff_stat": diff_stat.stdout.strip(),
    }


def _load_task_text(args: argparse.Namespace) -> str:
    if getattr(args, "task_file", None):
        return Path(args.task_file).read_text(encoding="utf-8")
    if getattr(args, "task", None) and args.task != "-":
        return args.task
    if not sys.stdin.isatty():
        return sys.stdin.read()
    raise ValueError("必须通过 --task、--task-file 或 stdin 提供任务内容。")


def _compose_prompt(task_text: str, raw: bool) -> str:
    if raw:
        return task_text
    return EXECUTION_ENVELOPE + task_text.strip() + "\n"


def _parse_last_message(last_msg_path: Path) -> tuple[Any, bool]:
    if not last_msg_path.is_file():
        return None, False
    text = last_msg_path.read_text(encoding="utf-8", errors="replace").strip()
    if not text:
        return None, False
    try:
        return json.loads(text), True
    except json.JSONDecodeError:
        return text, False


def cmd_status(_args: argparse.Namespace) -> int:
    try:
        codex_bin = find_codex_binary()
    except FileNotFoundError as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False, indent=2))
        return 1

    ver = _run_subprocess([codex_bin, "--version"], timeout=15)
    login = _run_subprocess([codex_bin, "login", "status"], timeout=15)
    login_text = (login.stdout + "\n" + login.stderr).strip()
    payload = {
        "ok": ver.returncode == 0 and login.returncode == 0,
        "codex_bin": codex_bin,
        "version": ver.stdout.strip() or ver.stderr.strip(),
        "login_status": login_text,
        "schema_path": str(DEFAULT_SCHEMA),
    }
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0 if payload["ok"] else 1


def _read_codex_default_model() -> str:
    cfg = Path.home() / ".codex" / "config.toml"
    if cfg.is_file():
        try:
            text = cfg.read_text(encoding="utf-8", errors="replace")
            m = re.search(r'^\s*model\s*=\s*"([^"]+)"', text, flags=re.MULTILINE)
            if m:
                return m.group(1).strip()
        except OSError:
            pass
    return "gpt-6.3-astra"


def _parse_effort_arg(value: str) -> str:
    slug = (value or "").strip().lower()
    if not EFFORT_SLUG_RE.match(slug):
        raise argparse.ArgumentTypeError(f"无效的思考档位: {value!r}")
    return slug


def _resolve_hard_timeout(args: argparse.Namespace) -> int:
    if args.timeout is not None and args.timeout >= 0:
        return args.timeout
    return EFFORT_DEFAULT_TIMEOUTS.get(args.effort or "medium", 1800)


def _resolve_idle_timeout(args: argparse.Namespace) -> int:
    if getattr(args, "idle_timeout", None) is not None:
        return max(0, int(args.idle_timeout))
    return EFFORT_DEFAULT_IDLE_TIMEOUTS.get(args.effort or "medium", 360)


def _execute_codex(
    args: argparse.Namespace,
    *,
    is_resume: bool,
) -> int:
    codex_bin = find_codex_binary()
    cwd = os.path.abspath(args.cwd)
    if not os.path.isdir(cwd):
        print(json.dumps({"ok": False, "error": f"工作目录不存在: {cwd}"}, ensure_ascii=False, indent=2))
        return 2

    task_text = _load_task_text(args)
    prompt = _compose_prompt(task_text, raw=args.raw)
    schema_path = Path(args.schema) if args.schema else DEFAULT_SCHEMA
    title = _extract_task_title(task_text, getattr(args, "title", None))
    hard_timeout = _resolve_hard_timeout(args)
    idle_timeout = _resolve_idle_timeout(args)

    conv_id = (
        getattr(args, "conversation_id", None)
        or os.environ.get("ANTIGRAVITY_CONVERSATION_ID")
        or os.environ.get("CONVERSATION_ID")
        or ""
    ).strip()

    if conv_id and not getattr(args, "force", False) and not _is_conversation_enabled(conv_id):
        print(
            json.dumps(
                {
                    "ok": False,
                    "blocked_by_toggle": True,
                    "conversation_id": conv_id,
                    "error": (
                        f"当前对话（{conv_id[:8]}）的 ChatGPT 力工开关未开启（enabled=false），已拒绝启动 Codex。"
                        "请直接由 Gemini 4 独立完成当前任务，切勿重试调用 codex_worker.py。"
                    ),
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return 3

    tracker = RunTracker(
        title=title,
        cwd=cwd,
        model=args.model or _read_codex_default_model(),
        effort=args.effort or "medium",
        sandbox=args.sandbox,
        worktree=bool(args.worktree),
        is_resume=is_resume,
        conversation_id=conv_id,
        session_id=getattr(args, "session_id", None) if is_resume and getattr(args, "session_id", None) != "last" else None,
    )

    with tempfile.TemporaryDirectory(prefix="agy_codex_") as tmpdir:
        last_msg_file = Path(tmpdir) / "last_message.txt"

        cmd: list[str] = [codex_bin, "exec"]
        if is_resume:
            cmd.extend(["-s", args.sandbox])
            if args.service_tier in ("fast", "flex"):
                cmd.extend(["--service-tier", args.service_tier])
            cmd.append("resume")

        cmd.extend(["--json", "--skip-git-repo-check", "-o", str(last_msg_file)])

        if not args.no_schema and schema_path.is_file():
            cmd.extend(["--output-schema", str(schema_path)])

        if args.model:
            cmd.extend(["-m", args.model])

        if args.effort:
            cmd.extend(["-c", f'model_reasoning_effort="{args.effort}"'])

        service_tier = getattr(args, "service_tier", None)
        if not is_resume and service_tier and service_tier != "default":
            cmd.extend(["--service-tier", service_tier])

        web_search = getattr(args, "web_search", None)
        if web_search:
            cmd.extend(["--web-search", web_search])

        cmd.extend(["-c", 'approval_policy="never"'])

        if args.ephemeral:
            cmd.append("--ephemeral")

        if args.worktree and not is_resume:
            cmd.append("--worktree")

        if not is_resume:
            cmd.extend(["-C", cwd, "-s", args.sandbox])
            if args.add_dir:
                for extra in args.add_dir:
                    cmd.extend(["--add-dir", os.path.abspath(extra)])
            cmd.append("-")
        else:
            cmd.extend(["-c", f'sandbox_mode="{args.sandbox}"'])
            if args.session_id == "last":
                cmd.append("--last")
            else:
                cmd.append(args.session_id)
            cmd.append("-")

        env = os.environ.copy()
        env.setdefault("PYTHONIOENCODING", "utf-8")

        proc = subprocess.Popen(
            cmd,
            cwd=cwd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            shell=False,
            creationflags=_creation_flags(),
            env=env,
        )
        tracker.set_child_pid(proc.pid)

        stderr_lines: list[str] = []

        def _drain_stderr() -> None:
            assert proc.stderr is not None
            for line in proc.stderr:
                stderr_lines.append(line.rstrip("\r\n"))
                if len(stderr_lines) > 200:
                    del stderr_lines[:100]

        stderr_thread = threading.Thread(target=_drain_stderr, daemon=True)
        stderr_thread.start()

        try:
            assert proc.stdin is not None
            proc.stdin.write(prompt)
            proc.stdin.close()
        except Exception:
            pass

        event_errors: list[str] = []
        raw_stdout_lines: list[str] = []
        stop_reason: str | None = None  # "hard_timeout" | "idle_timeout" | "cancelled"
        turn_finished = False
        deadline = time.monotonic() + hard_timeout if hard_timeout > 0 else None

        def _watchdog() -> None:
            nonlocal stop_reason
            while proc.poll() is None:
                now = time.monotonic()
                if tracker.is_cancel_requested():
                    stop_reason = "cancelled"
                    _kill_process_tree(proc)
                    return
                if deadline is not None and now >= deadline:
                    stop_reason = "hard_timeout"
                    _kill_process_tree(proc)
                    return
                if idle_timeout > 0 and (now - tracker.last_activity_mono) >= idle_timeout:
                    stop_reason = "idle_timeout"
                    _kill_process_tree(proc)
                    return
                # 周期性刷新 rollout 实时 Token 与 elapsed_sec
                tracker.sync_rollout_metrics()
                tracker.flush()
                time.sleep(0.8)

        wd_thread = threading.Thread(target=_watchdog, daemon=True)
        wd_thread.start()

        assert proc.stdout is not None
        try:
            for raw_line in proc.stdout:
                line = raw_line.strip()
                if not line:
                    continue
                raw_stdout_lines.append(line)
                try:
                    evt = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if isinstance(evt, dict):
                    tracker.handle_event(evt)
                    etype = evt.get("type")
                    if etype in ("error", "turn.failed"):
                        msg = evt.get("message") or evt.get("error")
                        if msg:
                            event_errors.append(str(msg))
                    if etype in ("turn.completed", "turn.failed"):
                        turn_finished = True
                        break
        except Exception:
            pass

        if turn_finished and proc.poll() is None:
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                _kill_process_tree(proc)
        else:
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                _kill_process_tree(proc)

        stderr_thread.join(timeout=1.5)
        session_id = tracker.state.get("session_id")
        if not session_id:
            m = UUID_RE.search("\n".join(raw_stdout_lines))
            if m:
                session_id = m.group(0)
                tracker.state["session_id"] = session_id

        git_info = _git_status_summary(cwd)

        # 处理手动停止或超时：完整保留 session_id、改动文件与现场摘要，便于续跑！
        if stop_reason in ("hard_timeout", "idle_timeout", "cancelled"):
            if stop_reason == "cancelled":
                st_code, err_text, rc = "cancelled", "用户已在控制面板手动停止本次 Codex 任务。", 130
            elif stop_reason == "idle_timeout":
                st_code, err_text, rc = "timeout", f"Codex 连续 {idle_timeout}s 无新进展（空闲超时），已安全中止。", 124
            else:
                st_code, err_text, rc = "timeout", f"Codex 达到总时长上限（{hard_timeout}s），已保留现场与 session_id。", 124

            tracker.add_event("error", "任务中止", err_text, status="error")
            tracker.finish(
                status=st_code,
                summary=tracker.last_agent_text[:260] if tracker.last_agent_text else err_text,
                blockers=[err_text],
                git_snapshot=git_info,
            )
            payload: dict[str, Any] = {
                "ok": False,
                "status": st_code,
                "run_id": tracker.run_id,
                "session_id": session_id,
                "elapsed_sec": tracker.state["elapsed_sec"],
                "cwd": cwd,
                "error": err_text,
                "resumable": bool(session_id),
                "files_touched": tracker.state["files_touched"],
                "last_phase": tracker.state["current_detail"],
                "stats": tracker.state["stats"],
            }
            if git_info is not None:
                payload["git_snapshot"] = git_info
            print(json.dumps(payload, ensure_ascii=False, indent=2))
            return rc

        exit_code = 0 if (turn_finished and not event_errors) else (proc.returncode if proc.returncode is not None else 1)

        worker_output, is_json = _parse_last_message(last_msg_file)
        if worker_output is None and tracker.last_agent_text:
            try:
                worker_output = json.loads(tracker.last_agent_text)
                is_json = True
            except json.JSONDecodeError:
                worker_output = tracker.last_agent_text
                is_json = False

        combined_err_blob = "\n".join(event_errors + stderr_lines[-10:])
        is_rate_limited = bool(event_errors) and bool(RATE_LIMIT_RE.search(combined_err_blob))

        final_status = "completed" if exit_code == 0 else ("rate_limited" if is_rate_limited else "failed")
        summary = ""
        changed_files: list[str] = []
        verification: list[dict[str, Any]] = []
        blockers: list[str] = list(event_errors)

        if isinstance(worker_output, dict):
            w_st = str(worker_output.get("status") or "")
            if w_st in ("completed", "partial", "blocked") and exit_code == 0:
                final_status = w_st
            summary = str(worker_output.get("summary") or "")
            if isinstance(worker_output.get("changed_files"), list):
                changed_files = [str(x) for x in worker_output["changed_files"]]
            if isinstance(worker_output.get("verification"), list):
                verification = worker_output["verification"]
            if isinstance(worker_output.get("blockers"), list):
                blockers.extend(str(x) for x in worker_output["blockers"] if x)
        elif isinstance(worker_output, str):
            summary = _shorten(worker_output, 280)

        tracker.finish(
            status=final_status,
            summary=summary,
            changed_files=changed_files,
            verification=verification,
            blockers=blockers,
            git_snapshot=git_info,
        )

        result: dict[str, Any] = {
            "ok": exit_code == 0,
            "status": final_status,
            "run_id": tracker.run_id,
            "exit_code": exit_code,
            "elapsed_sec": tracker.state["elapsed_sec"],
            "session_id": session_id,
            "cwd": cwd,
            "model": args.model or "(codex default)",
            "effort": args.effort or "(codex default)",
            "sandbox": args.sandbox,
            "structured_output": is_json,
            "worker_result": worker_output,
            "command_checks": tracker.command_checks,
            "stats": tracker.state["stats"],
        }
        if is_rate_limited:
            result["rate_limited"] = True
            result["hint"] = "ChatGPT 订阅额度已达上限，请立即由 Gemini 4 接管剩余收尾工作，切勿继续重试 Codex。"
        if event_errors:
            result["event_errors"] = event_errors
        if exit_code != 0 and stderr_lines:
            result["stderr_tail"] = "\n".join(stderr_lines[-20:]).strip()
        if git_info is not None:
            result["git_snapshot"] = git_info

        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0 if exit_code == 0 else exit_code


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Antigravity -> Codex CLI Multi-Agent Worker Dispatcher"
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_status = sub.add_parser("status", help="检查本机 Codex CLI 路径、版本与 Plus 登录状态")
    p_status.set_defaults(func=cmd_status)

    def add_common_flags(p: argparse.ArgumentParser) -> None:
        p.add_argument("--cwd", default=".", help="工作目录（默认当前目录）")
        p.add_argument("--conversation-id", default=None, help="所属 Antigravity 对话 ID（默认自动读取环境变量）")
        p.add_argument("--title", default=None, help="显示在监控面板中的简短任务标题")
        p.add_argument("-m", "--model", default=None, help="覆盖模型名，如 gpt-6.3-astra / gpt-6.2-sol")
        p.add_argument(
            "--effort",
            default=None,
            type=_parse_effort_arg,
            help="思考档位（low/medium/high/xhigh/max/ultra/persistent 及未来新增档位）",
        )
        p.add_argument(
            "--sandbox",
            default="workspace-write",
            choices=["read-only", "workspace-write", "danger-full-access"],
            help="沙箱写入权限（默认 workspace-write）",
        )
        p.add_argument(
            "--service-tier",
            default=None,
            choices=["default", "fast", "flex"],
            help="Codex 服务速度档位（default 标准 / fast 极速 / flex 省额）",
        )
        p.add_argument(
            "--web-search",
            default=None,
            choices=["disabled", "cached", "live"],
            help="联网搜索模式（disabled / cached / live）",
        )
        p.add_argument("--worktree", action="store_true", help="在独立 Git worktree 中执行")
        p.add_argument("--ephemeral", action="store_true", help="不持久化会话历史到磁盘")
        p.add_argument("--task", default=None, help="任务指令文本（传 - 则从 stdin 读取）")
        p.add_argument("--task-file", default=None, help="从 UTF-8 文件读取任务指令")
        p.add_argument("--raw", action="store_true", help="不添加反防御执行信封，原样透传 prompt")
        p.add_argument("--schema", default=None, help="自定义 JSON Schema 路径")
        p.add_argument("--no-schema", action="store_true", help="禁用 --output-schema 约束")
        p.add_argument("--force", action="store_true", help="仅当用户本轮明确口头指定用 ChatGPT 执行时绕过面板开关门禁")
        p.add_argument(
            "--timeout",
            type=int,
            default=None,
            help="硬超时秒数（默认按档位智能适配：low 480s / medium 720s / high 1200s / xhigh 1800s / max 2100s / ultra 2400s / persistent 3600s；0 表示不限）",
        )
        p.add_argument(
            "--idle-timeout",
            type=int,
            default=None,
            help="连续无任何新事件输出的空闲卡死超时秒数（默认按档位自适应：常规 360s / max&ultra 480s / persistent 600s；0 表示不限）",
        )

    p_run = sub.add_parser("run", help="新建一个 Codex 力工任务")
    add_common_flags(p_run)
    p_run.add_argument("--add-dir", action="append", default=[], help="额外允许写入的目录")
    p_run.set_defaults(func=lambda a: _execute_codex(a, is_resume=False))

    p_resume = sub.add_parser("resume", help="沿用 session_id 向同一个 Codex 力工打回返工或断点续跑")
    p_resume.add_argument("session_id", help="上次 run 返回的 session_id，或传 'last'")
    add_common_flags(p_resume)
    p_resume.set_defaults(func=lambda a: _execute_codex(a, is_resume=True))

    return parser


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    parser = build_parser()
    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
