#!/usr/bin/env python3
"""Antigravity MCP App Server for Codex Orchestrator (Per-Conversation Isolated).

支持按 Antigravity 对话 ID (`conversation_id`) 独立隔离：
1. 每个对话拥有独立的开启开关、模型、思考档位、沙箱与 Worktree 配置。
2. 每个对话独立展示自己的实时运行任务、历史记录与专属会话遥测 (tok/s、缓存、上下文、思考占比)。
3. 面板自动跟随当前聚焦对话（读取 Sidecar 写入的 focus.json），并支持一键切换「当前对话 / 全部对话」视图。
4. Plus 账号级 5h / 周剩余额度跨对话共享实时显示。
"""

from __future__ import annotations

import argparse
from contextlib import closing
import sqlite3
import ctypes
from datetime import datetime
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import time
import tempfile
from pathlib import Path
from typing import Any

from mcp import types
from mcp.server.mcpserver import MCPServer

PLUGIN_ROOT = Path(__file__).resolve().parent.parent
UI_HTML_PATH = PLUGIN_ROOT / "server" / "ui" / "panel.html"
APP_URI = "ui://local-codex/panel.html"
INLINE_URI = "ui://local-codex/inline.html"

EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]
EFFORT_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")
VALID_SANDBOXES = {"workspace-write", "read-only", "danger-full-access"}
VALID_SERVICE_TIERS = {"default", "fast", "flex"}

PLAN_LABELS: dict[str, str] = {
    "prolite": "Pro 100",
    "pro_100": "Pro 100",
    "pro100": "Pro 100",
    "pro": "Pro 200",
    "pro_200": "Pro 200",
    "pro200": "Pro 200",
    "plus": "Plus",
    "team": "Team",
    "business": "Business",
    "enterprise": "Enterprise",
    "edu": "Edu",
    "go": "Go",
    "free": "Free",
}


def _format_plan_label(plan_type: Any) -> str:
    key = str(plan_type or "").strip().lower()
    if not key:
        return "ChatGPT"
    if key in PLAN_LABELS:
        return PLAN_LABELS[key]
    return key.replace("_", " ").replace("-", " ").title()


def _format_window_meta(window_minutes: int) -> tuple[str, str, str]:
    """按 window_minutes 自动返回 (short_label, full_label, icon_kind)。"""
    mins = max(1, int(window_minutes or 0))
    if mins <= 60:
        return f"{mins}m", f"{mins} 分钟剩余", "clock"
    if mins < 1440:
        hrs = round(mins / 60)
        return f"{hrs}h", f"{hrs} 小时剩余", "clock"
    if mins == 1440:
        return "24h", "24 小时剩余", "calendar"
    if 8640 <= mins <= 11520:
        return "本周", "本周剩余", "calendar"
    days = max(1, round(mins / 1440))
    return f"{days}天", f"{days} 天剩余", "calendar"

MODEL_ZH_HINTS: dict[str, dict[str, str]] = {
    "gpt-6.3-astra": {"tag": "最新", "desc": "最新旗舰 · 深度直觉推理，支持 7 档含持久模式"},
    "gpt-6.2-astra": {"tag": "旗舰", "desc": "上代旗舰 · 复杂工程与深度推理（6 档）"},
    "gpt-6.2-sol": {"tag": "主力", "desc": "快速均衡 · 日常编码与通用开发（6 档）"},
    "gpt-6.1-terra": {"tag": "视觉", "desc": "高效多模态 · 视觉理解与桌面操作（6 档）"},
    "gpt-6.1-sol": {"tag": "上代", "desc": "上代日常编码与通用模型（6 档）"},
    "gpt-6-astra": {"tag": "上代", "desc": "上代复杂工程推理模型（6 档）"},
    "gpt-6-sol": {"tag": "经典", "desc": "经典编码与日常任务模型（6 档）"},
    "gpt-6-luna": {"tag": "轻量", "desc": "高速低耗 · 简单快速任务（5 档）"},
    "gpt-5.6-sol": {"tag": "旧版", "desc": "旧版日常编码模型"},
    "gpt-5.6-terra": {"tag": "旧版", "desc": "旧版均衡 Agent 编码模型"},
    "gpt-5.6-luna": {"tag": "旧版", "desc": "旧版轻量快速模型"},
}

DEFAULT_MODEL_CATALOG = [
    {"slug": "gpt-6.3-astra", "displayName": "GPT-6.3-Astra", "tag": "最新", "desc": "最新旗舰 · 深度直觉推理，支持 7 档含持久模式", "efforts": EFFORT_LEVELS},
    {"slug": "gpt-6.2-sol", "displayName": "GPT-6.2-Sol", "tag": "主力", "desc": "快速均衡 · 日常编码与通用开发（6 档）", "efforts": EFFORT_LEVELS[:6]},
    {"slug": "gpt-6.2-astra", "displayName": "GPT-6.2-Astra", "tag": "旗舰", "desc": "上代旗舰 · 复杂工程与深度推理（6 档）", "efforts": EFFORT_LEVELS[:6]},
    {"slug": "gpt-6.1-terra", "displayName": "GPT-6.1 Terra", "tag": "视觉", "desc": "高效多模态 · 视觉理解与桌面操作（6 档）", "efforts": EFFORT_LEVELS[:6]},
]

_CODEX_HOME = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex").expanduser()
_DEFAULT_DATA_DIR = Path.home() / ".gemini" / "antigravity" / "plugin_data" / "local-codex"
_DATA_DIR: Path = _DEFAULT_DATA_DIR
_RUN_ID = re.compile(r"run_[0-9]{8}_[0-9]{6}_[a-f0-9]{6}")
_STATUS_CACHE: dict[str, Any] = {"ts": 0.0, "data": None}
_QUOTA_CACHE: dict[str, Any] = {"ts": 0.0, "data": None}
_METRICS_CACHE: dict[str, Any] = {"key": "", "ts": 0.0, "data": {"available": False}}


def _resolve_data_dir(cli_dir: str | None) -> Path:
    candidates = [cli_dir, os.environ.get("PLUGIN_DATA")]
    for raw in candidates:
        if raw and raw.strip() and "${PLUGIN_DATA}" not in raw:
            p = Path(raw.strip()).expanduser().resolve()
            p.mkdir(parents=True, exist_ok=True)
            return p
    fallback = _DEFAULT_DATA_DIR
    fallback.mkdir(parents=True, exist_ok=True)
    return fallback


def _settings_file() -> Path:
    return _DATA_DIR / "settings.json"


def _focus_file() -> Path:
    return _DATA_DIR / "focus.json"


def _runs_dir() -> Path:
    d = _DATA_DIR / "runs"
    if d.resolve() != _DATA_DIR.resolve() / "runs":
        raise ValueError("任务目录不能重定向")
    d.mkdir(parents=True, exist_ok=True)
    return d


def _atomic_write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=path.parent, delete_on_close=False) as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.close()
        Path(f.name).replace(path)


def _creation_flags() -> int:
    if sys.platform == "win32":
        return getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
    return 0


def _startupinfo() -> Any:
    if sys.platform == "win32":
        si = subprocess.STARTUPINFO()
        si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        si.wShowWindow = subprocess.SW_HIDE
        return si
    return None


def _pid_alive(pid: int) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    if sys.platform == "win32":
        try:
            PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
            STILL_ACTIVE = 259
            open_process = ctypes.windll.kernel32.OpenProcess
            open_process.restype = ctypes.c_void_p
            handle = ctypes.c_void_p(open_process(PROCESS_QUERY_LIMITED_INFORMATION, False, pid))
            if not handle:
                return False
            try:
                code = ctypes.c_ulong()
                if ctypes.windll.kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
                    return code.value == STILL_ACTIVE
                return False
            finally:
                ctypes.windll.kernel32.CloseHandle(handle)
        except Exception:
            return False
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def _parse_iso_ts(raw: Any) -> float | None:
    if not isinstance(raw, str) or not raw:
        return None
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00")).timestamp()
    except Exception:
        return None


def _format_reset_countdown(resets_at: int | float | None, now: float) -> str:
    if not isinstance(resets_at, (int, float)) or resets_at <= 0:
        return ""
    diff = int(resets_at - now)
    if diff <= 0:
        return "已重置"
    days, rem = divmod(diff, 86400)
    hours, rem = divmod(rem, 3600)
    mins = rem // 60
    if days > 0:
        return f"{days}d {hours}h"
    if hours > 0:
        return f"{hours}h {mins}m"
    return f"{max(1, mins)}m"


def _build_quota_window(win: Any, now: float, default_minutes: int, slot: str = "primary") -> dict[str, Any] | None:
    if not isinstance(win, dict):
        return None
    used = win.get("used_percent")
    if not isinstance(used, (int, float)):
        return None
    resets_at = win.get("resets_at")
    expired = isinstance(resets_at, (int, float)) and resets_at > 0 and resets_at <= now
    eff_used = 0.0 if expired else max(0.0, min(100.0, float(used)))
    remaining = round(max(0.0, min(100.0, 100.0 - eff_used)), 1)
    win_mins = int(win.get("window_minutes") or default_minutes)
    short_lbl, full_lbl, icon_kind = _format_window_meta(win_mins)
    return {
        "slot": slot,
        "label": full_lbl,
        "short_label": short_lbl,
        "icon": icon_kind,
        "used_percent": round(eff_used, 1),
        "remaining_percent": remaining,
        "window_minutes": win_mins,
        "resets_at": int(resets_at) if isinstance(resets_at, (int, float)) else None,
        "reset_in": _format_reset_countdown(resets_at, now),
        "expired_reset": expired,
    }


def _read_tail_chunk(f: Path, max_bytes: int = 524288) -> str:
    size = f.stat().st_size
    with f.open("rb") as fp:
        if size > max_bytes:
            fp.seek(size - max_bytes)
        return fp.read().decode("utf-8", errors="replace")


def _parse_session_file(f: Path, now: float, *, max_bytes: int = 524288) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    """解析单个 Codex rollout jsonl，返回 (quota_obj, metrics_obj)。"""
    try:
        chunk = _read_tail_chunk(f, max_bytes=max_bytes)
    except OSError:
        return None, None

    req_start_ts: float | None = None
    last_speed: float | None = None
    last_dur: float | None = None
    req_count = 0
    last_info: dict[str, Any] | None = None
    last_rl: dict[str, Any] | None = None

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

        if otype == "event_msg" and ptype == "task_started":
            req_start_ts = ts
        elif otype == "response_item" and ptype == "custom_tool_call_output":
            req_start_ts = ts
        elif otype == "response_item" and ptype == "message" and isinstance(payload, dict) and payload.get("role") == "user":
            req_start_ts = ts
        elif otype == "token_usage_record" and isinstance(payload, dict):
            req_count += 1
            usage = payload.get("usage")
            out_tok = int(usage.get("output_tokens") or 0) if isinstance(usage, dict) else 0
            if ts is not None and req_start_ts is not None and out_tok > 0:
                dt = ts - req_start_ts
                if 0.15 <= dt <= 300.0:
                    last_dur = round(dt, 1)
                    last_speed = round(out_tok / dt, 1)
            if ts is not None:
                req_start_ts = ts
        elif otype == "event_msg" and ptype == "token_count" and isinstance(payload, dict):
            if isinstance(payload.get("info"), dict):
                last_info = payload["info"]
            if isinstance(payload.get("rate_limits"), dict):
                last_rl = payload["rate_limits"]

    quota_out = None
    if isinstance(last_rl, dict):
        primary = _build_quota_window(last_rl.get("primary"), now, 300, "primary")
        secondary = _build_quota_window(last_rl.get("secondary"), now, 10080, "secondary")
        windows = [w for w in (primary, secondary) if w is not None]
        raw_credits = last_rl.get("credits") if isinstance(last_rl.get("credits"), dict) else None
        credits_obj = (
            {
                "has_credits": bool(raw_credits.get("has_credits")),
                "unlimited": bool(raw_credits.get("unlimited")),
                "balance": str(raw_credits.get("balance") or "0"),
            }
            if raw_credits
            else None
        )
        plan_type = str(last_rl.get("plan_type") or "").strip().lower()
        if windows or plan_type or (credits_obj and (credits_obj["has_credits"] or credits_obj["unlimited"])):
            # 按真实 window_minutes 智能归位兼容字段，不再误把 10080 分钟周额度塞进 five_hour
            five_hour = next((w for w in windows if w["window_minutes"] < 1440), None)
            weekly = next((w for w in windows if w["window_minutes"] >= 1440), None)
            quota_out = {
                "available": True,
                "plan_type": plan_type or "unknown",
                "plan_label": _format_plan_label(plan_type),
                "limit_id": str(last_rl.get("limit_id") or "codex"),
                "limit_name": last_rl.get("limit_name"),
                "windows": windows,
                "five_hour": five_hour,
                "weekly": weekly,
                "credits": credits_obj,
                "observed_at": int(f.stat().st_mtime),
            }

    metrics_out = None
    if isinstance(last_info, dict):
        lu = last_info.get("last_token_usage") or {}
        tu = last_info.get("total_token_usage") or {}
        ctx_win = int(last_info.get("model_context_window") or 0)
        l_in = int(lu.get("input_tokens") or 0)
        l_cached = int(lu.get("cached_input_tokens") or 0)
        l_out = int(lu.get("output_tokens") or 0)
        l_reason = int(lu.get("reasoning_output_tokens") or 0)
        t_in = int(tu.get("input_tokens") or 0)
        t_cached = int(tu.get("cached_input_tokens") or 0)
        t_out = int(tu.get("output_tokens") or 0)
        t_reason = int(tu.get("reasoning_output_tokens") or 0)
        metrics_out = {
            "available": True,
            "tok_per_sec": last_speed,
            "last_duration_sec": last_dur,
            "cache_hit_rate": round((l_cached / l_in) * 100.0, 1) if l_in > 0 else None,
            "total_cache_hit_rate": round((t_cached / t_in) * 100.0, 1) if t_in > 0 else None,
            "context_used": l_in,
            "context_window": ctx_win,
            "context_percent": round((l_in / ctx_win) * 100.0, 1) if ctx_win > 0 and l_in > 0 else None,
            "reasoning_ratio": round((l_reason / l_out) * 100.0, 1) if l_out > 0 else None,
            "last_input_tokens": l_in,
            "last_cached_tokens": l_cached,
            "last_output_tokens": l_out,
            "last_reasoning_tokens": l_reason,
            "total_input_tokens": t_in,
            "total_cached_tokens": t_cached,
            "total_output_tokens": t_out,
            "total_reasoning_tokens": t_reason,
            "requests_count": req_count,
            "updated_at": int(f.stat().st_mtime),
        }
    return quota_out, metrics_out


def _annotate_quota_exhaustion(quota: dict[str, Any]) -> dict[str, Any]:
    exhausted = False
    exhausted_label = ""
    credits = quota.get("credits") or {}
    if not credits.get("unlimited"):
        windows = quota.get("windows")
        if not isinstance(windows, list):
            windows = [w for w in (quota.get("five_hour"), quota.get("weekly")) if isinstance(w, dict)]
        plan_lbl = quota.get("plan_label") or _format_plan_label(quota.get("plan_type"))
        for w in windows:
            if isinstance(w, dict) and not w.get("expired_reset"):
                rem = w.get("remaining_percent")
                if isinstance(rem, (int, float)) and rem <= 0.5:
                    exhausted = True
                    rin = w.get("reset_in") or ""
                    w_name = (w.get("short_label") or w.get("label") or "").replace("剩余", "")
                    exhausted_label = f"{plan_lbl} {w_name}额度已用尽" + (f" · {rin} 后重置" if rin else "")
                    break
    quota["exhausted"] = exhausted
    quota["exhausted_label"] = exhausted_label
    return quota


def _refresh_quota_countdowns(cached: dict[str, Any], now: float) -> dict[str, Any]:
    def _tick_win(w: Any) -> None:
        if not isinstance(w, dict):
            return
        ra = w.get("resets_at")
        if isinstance(ra, (int, float)) and ra > 0:
            w["reset_in"] = _format_reset_countdown(ra, now)
            if ra <= now:
                w["used_percent"] = 0.0
                w["remaining_percent"] = 100.0
                w["expired_reset"] = True

    if isinstance(cached.get("windows"), list):
        for w in cached["windows"]:
            _tick_win(w)
    _tick_win(cached.get("five_hour"))
    _tick_win(cached.get("weekly"))
    return _annotate_quota_exhaustion(cached)


def _read_global_quota(force: bool = False) -> dict[str, Any]:
    now = time.time()
    if not force and _QUOTA_CACHE["data"] is not None and (now - _QUOTA_CACHE["ts"]) < 5:
        cached = json.loads(json.dumps(_QUOTA_CACHE["data"]))
        return _refresh_quota_countdowns(cached, now)

    quota: dict[str, Any] = {
        "available": False,
        "plan_type": "",
        "plan_label": "ChatGPT",
        "windows": [],
        "five_hour": None,
        "weekly": None,
        "credits": None,
        "observed_at": None,
    }
    sessions_dir = _CODEX_HOME / "sessions"
    if sessions_dir.is_dir():
        try:
            files = sorted(sessions_dir.rglob("*.jsonl"), key=lambda p: p.stat().st_mtime, reverse=True)[:10]
            for f in files:
                q, _m = _parse_session_file(f, now, max_bytes=524288)
                if not (q and q.get("available")) and f.stat().st_size > 524288:
                    q, _m = _parse_session_file(f, now, max_bytes=2097152)
                if q and q.get("available"):
                    quota = q
                    break
        except Exception:
            pass
    quota = _annotate_quota_exhaustion(quota)
    _QUOTA_CACHE.update({"ts": now, "data": quota})
    return quota


def _read_scoped_metrics(
    session_ids: list[str] | None,
    *,
    allow_global_fallback: bool,
    force: bool = False,
    has_active: bool = False,
) -> dict[str, Any]:
    now = time.time()
    sids = [s for s in (session_ids or []) if isinstance(s, str) and len(s) >= 8]
    cache_key = f"{'|'.join(sids[:8])}::{int(allow_global_fallback)}"
    ttl = 2.0 if has_active else 6.0
    if not force and _METRICS_CACHE["key"] == cache_key and (now - _METRICS_CACHE["ts"]) < ttl:
        return dict(_METRICS_CACHE["data"])

    empty = {"available": False}
    sessions_dir = _CODEX_HOME / "sessions"
    if not sessions_dir.is_dir():
        _METRICS_CACHE.update({"key": cache_key, "ts": now, "data": empty})
        return empty
    result = empty
    try:
        files = sorted(sessions_dir.rglob("*.jsonl"), key=lambda p: p.stat().st_mtime, reverse=True)[:30]
        if sids:
            for sid in sids:
                for f in files:
                    if sid in f.name:
                        _q, m = _parse_session_file(f, now)
                        if m and m.get("available"):
                            result = m
                            break
                if result.get("available"):
                    break
        if not result.get("available") and allow_global_fallback:
            for f in files[:6]:
                _q, m = _parse_session_file(f, now)
                if m and m.get("available"):
                    result = m
                    break
    except Exception:
        pass
    _METRICS_CACHE.update({"key": cache_key, "ts": now, "data": result})
    return dict(result)


def _read_codex_default_model() -> str:
    cfg = _CODEX_HOME / "config.toml"
    if cfg.is_file():
        try:
            text = cfg.read_text(encoding="utf-8", errors="replace")
            m = re.search(r'^\s*model\s*=\s*"([^"]+)"', text, flags=re.MULTILINE)
            if m:
                return m.group(1).strip()
        except OSError:
            pass
    return "gpt-6.3-astra"


def _discover_model_catalog(selected_slug: str = "") -> list[dict[str, Any]]:
    catalog: list[dict[str, Any]] = []
    seen: set[str] = set()
    cache_path = _CODEX_HOME / "models_cache.json"
    if cache_path.is_file():
        try:
            raw = json.loads(cache_path.read_text(encoding="utf-8", errors="replace"))
            items = raw.get("models", raw) if isinstance(raw, dict) else raw
            if isinstance(items, list):
                for item in items:
                    if not isinstance(item, dict):
                        continue
                    slug = str(item.get("slug") or item.get("id") or "").strip()
                    if not slug or slug in seen:
                        continue
                    if item.get("visibility") == "hide" and slug != selected_slug:
                        continue
                    seen.add(slug)
                    hint = MODEL_ZH_HINTS.get(slug, {})
                    raw_eff = item.get("supported_reasoning_levels") or []
                    efforts: list[str] = []
                    effort_descs: dict[str, str] = {}
                    for x in raw_eff:
                        if isinstance(x, dict):
                            e = str(x.get("effort") or "").strip().lower()
                            d = str(x.get("description") or "").strip()
                        else:
                            e = str(x or "").strip().lower()
                            d = ""
                        if e and EFFORT_SLUG_RE.match(e) and e not in efforts:
                            efforts.append(e)
                            if d:
                                effort_descs[e] = d
                    catalog.append(
                        {
                            "slug": slug,
                            "displayName": str(item.get("display_name") or slug),
                            "tag": hint.get("tag", ""),
                            "desc": hint.get("desc") or str(item.get("description") or ""),
                            "efforts": efforts or list(EFFORT_LEVELS),
                            "effortDescriptions": effort_descs,
                            "defaultEffort": str(item.get("default_reasoning_level") or "medium").strip().lower(),
                        }
                    )
        except Exception:
            pass

    default_m = _read_codex_default_model()
    if default_m and default_m not in seen:
        hint = MODEL_ZH_HINTS.get(default_m, {})
        catalog.insert(
            0,
            {
                "slug": default_m,
                "displayName": default_m,
                "tag": hint.get("tag", "默认"),
                "desc": hint.get("desc", "本机 Codex 默认模型"),
                "efforts": list(EFFORT_LEVELS),
                "effortDescriptions": {},
                "defaultEffort": "medium",
            },
        )
    return catalog or list(DEFAULT_MODEL_CATALOG)


def _find_codex_binary() -> str | None:
    env_override = os.environ.get("CODEX_BIN")
    if env_override and os.path.isfile(env_override):
        return env_override
    if sys.platform == "win32":
        try:
            import winreg

            base = r"Software\Classes\Local Settings\Software\Microsoft\Windows\CurrentVersion\AppModel\Repository\Packages"
            hits: list[tuple[str, str]] = []
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, base) as key:
                idx = 0
                while True:
                    try:
                        sub = winreg.EnumKey(key, idx)
                        idx += 1
                    except OSError:
                        break
                    if not sub.startswith("OpenAI.Codex_"):
                        continue
                    try:
                        with winreg.OpenKey(key, sub) as sk:
                            root, _ = winreg.QueryValueEx(sk, "PackageRootFolder")
                            exe = os.path.join(root, "app", "resources", "codex.exe")
                            if os.path.isfile(exe):
                                hits.append((sub, exe))
                    except OSError:
                        continue
            if hits:
                hits.sort(key=lambda x: x[0], reverse=True)
                return hits[0][1]
        except Exception:
            pass
    for name in ("codex.exe", "codex.cmd", "codex"):
        found = shutil.which(name)
        if found:
            return found
    vs_hits = sorted(
        glob.glob(str(Path.home() / ".vscode" / "extensions" / "openai.chatgpt-*" / "bin" / "*" / "codex.exe")),
        reverse=True,
    )
    for hit in vs_hits:
        if os.path.isfile(hit):
            return hit
    return None


def _check_codex_status(force: bool = False) -> dict[str, Any]:
    now = time.time()
    if not force and _STATUS_CACHE["data"] and (now - _STATUS_CACHE["ts"]) < 60:
        return _STATUS_CACHE["data"]

    codex_bin = _find_codex_binary()
    if not codex_bin:
        data = {"ok": False, "codex_bin": None, "version": "", "login_status": "未检测到 Codex CLI"}
        _STATUS_CACHE.update({"ts": now, "data": data})
        return data
    try:
        ver = subprocess.run(
            [codex_bin, "--version"],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=10, shell=False, creationflags=_creation_flags(), startupinfo=_startupinfo(),
        )
        login = subprocess.run(
            [codex_bin, "login", "status"],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=10, shell=False, creationflags=_creation_flags(), startupinfo=_startupinfo(),
        )
        login_msg = "已登录 Codex" if login.returncode == 0 else "请检查 Codex 登录状态"
        data = {
            "ok": ver.returncode == 0 and login.returncode == 0,
            "codex_bin": codex_bin,
            "version": (ver.stdout or ver.stderr).strip(),
            "login_status": login_msg,
        }
    except Exception as exc:
        data = {"ok": False, "codex_bin": codex_bin, "version": "", "login_status": f"检测异常: {exc}"}
    _STATUS_CACHE.update({"ts": now, "data": data})
    return data


def _read_codex_default_service_tier() -> str:
    cfg = _CODEX_HOME / "config.toml"
    if cfg.is_file():
        try:
            text = cfg.read_text(encoding="utf-8", errors="replace")
            m = re.search(r'^\s*service_tier\s*=\s*"([^"]+)"', text, flags=re.MULTILINE)
            if m:
                val = m.group(1).strip().lower()
                if val in VALID_SERVICE_TIERS:
                    return val
        except OSError:
            pass
    return "default"


MODES = {"auto", "quick", "standard", "rigorous", "research", "parallel", "expert", "economy"}


def _default_cfg_entry() -> dict[str, Any]:
    return {
        "enabled": False,
        "model": _read_codex_default_model(),
        "mode": "auto",
        "effort": "medium",
        "sandbox": "workspace-write",
        "service_tier": _read_codex_default_service_tier(),
        "worktree": False,
    }


def _normalize_cfg_entry(raw: Any, fallback: dict[str, Any]) -> dict[str, Any]:
    base = dict(fallback)
    if isinstance(raw, dict):
        if isinstance(raw.get("mode"), str) and raw["mode"] in MODES:
            base["mode"] = raw["mode"]
        if isinstance(raw.get("enabled"), bool):
            base["enabled"] = raw["enabled"]
        model = str(raw.get("model") or "").strip()
        if re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9./_:-]{0,127}", model):
            base["model"] = model
        raw_eff = str(raw.get("effort") or "").strip().lower()
        if raw_eff and EFFORT_SLUG_RE.match(raw_eff):
            base["effort"] = raw_eff
        if raw.get("sandbox") in VALID_SANDBOXES:
            base["sandbox"] = raw["sandbox"]
        raw_tier = str(raw.get("service_tier") or raw.get("serviceTier") or "").strip().lower()
        if raw_tier in VALID_SERVICE_TIERS:
            base["service_tier"] = raw_tier
        base["worktree"] = bool(raw.get("worktree", base["worktree"]))
    return base


def _load_settings_doc() -> dict[str, Any]:
    base_def = _default_cfg_entry()
    doc: dict[str, Any] = {"version": 2, "defaults": base_def, "draft": None, "conversations": {}}
    sf = _settings_file()
    if sf.is_file():
        try:
            saved = json.loads(sf.read_text(encoding="utf-8"))
            if isinstance(saved, dict):
                if saved.get("version") == 2 or "conversations" in saved:
                    doc["defaults"] = _normalize_cfg_entry(saved.get("defaults"), base_def)
                    doc["defaults"]["enabled"] = False  # 新对话默认关闭，避免跨对话串联
                    doc["draft"] = saved.get("draft") if isinstance(saved.get("draft"), dict) else None
                    doc["conversations"] = saved.get("conversations") if isinstance(saved.get("conversations"), dict) else {}
                else:
                    # 平滑迁移旧版 v1 平铺配置：保留偏好模型/档位为 defaults，但默认关闭新对话
                    migrated = _normalize_cfg_entry(saved, base_def)
                    migrated["enabled"] = False
                    doc["defaults"] = migrated
        except Exception:
            pass
    doc["defaults"]["mode"] = "auto"
    if doc["defaults"]["sandbox"] == "danger-full-access":
        doc["defaults"]["sandbox"] = "workspace-write"
    return doc


def _read_focus_conversation() -> str:
    ff = _focus_file()
    if ff.is_file():
        try:
            d = json.loads(ff.read_text(encoding="utf-8"))
            if isinstance(d, dict):
                return str(d.get("conversation_id") or "").strip()
        except Exception:
            pass
    return ""


def _resolve_target_conv(conversation_id: str | None) -> str:
    # Omitted means follow the focused conversation. An explicit empty ID is a draft.
    if isinstance(conversation_id, str):
        return conversation_id.strip()
    return _read_focus_conversation()


def _load_settings_for(conv_id: str, doc: dict[str, Any] | None = None) -> dict[str, Any]:
    if doc is None:
        doc = _load_settings_doc()
    defs = doc["defaults"]
    if conv_id and isinstance(doc["conversations"].get(conv_id), dict):
        return _normalize_cfg_entry(doc["conversations"][conv_id], defs)
    if not conv_id and isinstance(doc.get("draft"), dict):
        ts = doc["draft"].get("updated_epoch")
        if isinstance(ts, (int, float)) and (time.time() - ts) <= 600:
            return _normalize_cfg_entry(doc["draft"], defs)
    return dict(defs)


def _save_settings_for(conv_id: str, patch: dict[str, Any]) -> dict[str, Any]:
    doc = _load_settings_doc()
    cur = _load_settings_for(conv_id, doc)
    merged = _normalize_cfg_entry(patch, cur)
    merged["updated_at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    merged["updated_epoch"] = time.time()

    # 同步把用户最近偏好的模型/档位/沙箱/服务档位更新为新对话默认模板（但新对话默认开关始终关闭）
    doc["defaults"] = {
        "enabled": False,
        "model": merged["model"],
        "effort": merged["effort"],
        "sandbox": "workspace-write" if merged["sandbox"] == "danger-full-access" else merged["sandbox"],
        "service_tier": merged.get("service_tier", "default"),
        "worktree": merged["worktree"],
    }

    if conv_id:
        convs = doc.setdefault("conversations", {})
        convs[conv_id] = merged
        # 仅保留最近 50 个对话配置，防止无限膨胀
        if len(convs) > 50:
            ordered = sorted(
                convs.items(),
                key=lambda kv: float(kv[1].get("updated_epoch") or 0) if isinstance(kv[1], dict) else 0.0,
                reverse=True,
            )[:50]
            doc["conversations"] = dict(ordered)
    else:
        doc["draft"] = merged

    _atomic_write_json(_settings_file(), doc)
    return merged


def _load_runs_overview(conv_id: str, scope: str = "current") -> dict[str, Any]:
    rdir = _runs_dir()
    idx_file = rdir / "index.json"
    items: list[dict[str, Any]] = []
    if idx_file.is_file() and not idx_file.is_symlink():
        try:
            loaded = json.loads(idx_file.read_text(encoding="utf-8"))
            if isinstance(loaded, list):
                items = [x for x in loaded if isinstance(x, dict)]
        except Exception:
            items = []

    now = time.time()
    active_details: list[dict[str, Any]] = []
    recent: list[dict[str, Any]] = []
    other_active_count = 0
    scoped_session_ids: list[str] = []

    for row in items:
        if not _valid_run_id(row.get("run_id")):
            continue
        is_running = row.get("status") == "running"
        if is_running:
            pid = row.get("pid")
            if isinstance(pid, int) and not _pid_alive(pid):
                row["status"] = "interrupted"
                row["phase"] = "已中断"
                is_running = False
            else:
                started_epoch = row.get("started_epoch")
                if isinstance(started_epoch, (int, float)) and started_epoch > 0:
                    row["elapsed_sec"] = round(max(0.0, now - started_epoch), 1)

        if not _in_scope(row, conv_id, scope):
            if is_running:
                other_active_count += 1
            continue

        sid = row.get("session_id")
        if isinstance(sid, str) and sid and sid not in scoped_session_ids:
            scoped_session_ids.append(sid)

        if is_running:
            detail = _load_run_detail(row["run_id"], conv_id, scope)
            active_details.append(detail or row)
        else:
            recent.append(row)

    return {
        "active": active_details,
        "recent": recent[:15],
        "other_active_count": other_active_count,
        "session_ids": scoped_session_ids,
    }


def _valid_run_id(run_id: Any) -> bool:
    return isinstance(run_id, str) and _RUN_ID.fullmatch(run_id) is not None


def _in_scope(row: dict[str, Any], conv_id: str, scope: str) -> bool:
    return scope == "all" or (bool(conv_id) and row.get("conversation_id") == conv_id)


def _load_run_detail(run_id: str, conv_id: str, scope: str) -> dict[str, Any] | None:
    if not _valid_run_id(run_id):
        return None
    p = _runs_dir() / f"{run_id}.json"
    if p.is_symlink() or not p.is_file():
        return None
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        if not isinstance(data, dict) or data.get("run_id") != run_id or not _in_scope(data, conv_id, scope):
            return None
        if data.get("status") == "running" and isinstance(data.get("started_epoch"), (int, float)):
            data["elapsed_sec"] = round(max(0.0, time.time() - data["started_epoch"]), 1)
        return data
    except (OSError, ValueError):
        return None


def _stop_run(run_id: str, conv_id: str, scope: str) -> tuple[bool, str]:
    detail = _load_run_detail(run_id, conv_id, scope)
    if not detail or detail.get("status") != "running" or not _pid_alive(detail.get("pid")):
        return False, "当前范围内没有该运行中的任务"
    # The worker owns the child process. Never terminate a PID taken from a JSON log.
    cancel_file = _runs_dir() / f"{run_id}.cancel"
    try:
        with cancel_file.open("x", encoding="utf-8") as flag:
            flag.write(str(time.time()))
    except FileExistsError:
        return False, "停止请求已存在"
    except OSError:
        return False, "无法发送停止请求"
    return True, "已发送停止请求"


def _clear_finished_runs(conv_id: str, scope: str = "current") -> dict[str, Any]:
    if sys.platform != "win32":
        return _clear_finished_runs_locked(conv_id, scope)
    import msvcrt

    # Match the worker's index lock to retain newly launched tasks.
    with (_runs_dir() / "index.lock").open("a+b") as lock:
        lock.seek(0)
        msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
        try:
            return _clear_finished_runs_locked(conv_id, scope)
        finally:
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)


def _clear_finished_runs_locked(conv_id: str, scope: str) -> dict[str, Any]:
    rdir = _runs_dir()
    idx_file = rdir / "index.json"
    if not idx_file.is_file() or idx_file.is_symlink():
        return _load_runs_overview(conv_id, scope)
    items = json.loads(idx_file.read_bytes())
    if not isinstance(items, list):
        raise ValueError("任务索引无效")
    kept = []
    removed = []
    for row in items:
        if not isinstance(row, dict) or not _valid_run_id(row.get("run_id")) or not _in_scope(row, conv_id, scope):
            kept.append(row)
            continue
        run_id = row["run_id"]
        detail = _load_run_detail(run_id, conv_id, scope)
        file = rdir / f"{run_id}.json"
        if (file.exists() and not detail) or any(
            item.get("status") == "running" and _pid_alive(item.get("pid")) for item in (row, detail or {})
        ):
            kept.append(row)
        else:
            removed.append(file)
    if removed:
        _atomic_write_json(idx_file, kept)
        for file in removed:
            file.unlink(missing_ok=True)
    return _load_runs_overview(conv_id, scope)


def _build_full_state(
    *,
    conversation_id: str | None = None,
    scope: str = "current",
    refresh_status: bool = False,
) -> dict[str, Any]:
    conv_id = _resolve_target_conv(conversation_id)
    scope_norm = "all" if scope == "all" else "current"
    settings = _load_settings_for(conv_id)
    catalog = _discover_model_catalog(settings["model"])
    runs_info = _load_runs_overview(conv_id, scope_norm)
    quota = _read_global_quota(force=refresh_status)
    metrics = _read_scoped_metrics(
        runs_info.get("session_ids") or [],
        allow_global_fallback=(scope_norm == "all"),
        force=refresh_status,
        has_active=bool(runs_info.get("active")),
    )
    return {
        **settings,
        "conversation_id": conv_id,
        "scope": scope_norm,
        "model_catalog": catalog,
        "available_models": [m["slug"] for m in catalog],
        "codex_status": _check_codex_status(force=refresh_status),
        "quota": quota,
        "metrics": metrics,
        "runs": {
            "active": runs_info["active"],
            "recent": runs_info["recent"],
            "other_active_count": runs_info["other_active_count"],
        },
        "settings_path": str(_settings_file()),
    }


def _summary_text(st: dict[str, Any]) -> str:
    mode = "已开启 ChatGPT 力工执行" if st["enabled"] else "已关闭（仅 Gemini 4 独立执行）"
    cid = st.get("conversation_id") or "新对话"
    active_n = len(st.get("runs", {}).get("active", []))
    plan_lbl = (st.get("quota") or {}).get("plan_label") or "ChatGPT"
    tier = st.get("service_tier") or "default"
    tier_hint = f" | 速度={tier}" if tier != "default" else ""
    run_hint = f" | 本对话运行中={active_n}" if active_n else ""
    return (
        f"Codex 力工面板（{cid[:8]} · {plan_lbl}）：{mode} | "
        f"模型={st['model']} | 思考档位={st['effort']}{tier_hint} | "
        f"沙箱={st['sandbox']} | Worktree={'开启' if st['worktree'] else '关闭'}{run_hint}"
    )


def _public_settings(st: dict[str, Any]) -> types.CallToolResult:
    # Full task logs and local paths are only used by the app's scoped state request.
    fields = ("conversation_id", "enabled", "model", "effort", "sandbox", "service_tier", "worktree")
    return types.CallToolResult(
        content=[types.TextContent(type="text", text=_summary_text(st))],
        structured_content={k: st[k] for k in fields},
    )


mcp = MCPServer("local-codex")


@mcp.resource(
    APP_URI,
    name="Local Codex Panel",
    description="按对话独立隔离的 ChatGPT (Codex) 执行开关、星尘档位滑块、额度遥测与实时工作进度监视器",
    mime_type="text/html;profile=mcp-app",
    meta={"ui": {"prefersBorder": False}},
)
def panel_html() -> str:
    if UI_HTML_PATH.is_file():
        return UI_HTML_PATH.read_text(encoding="utf-8")
    return "<html><body><h3>panel.html 尚未构建，请运行 ui-src/build.mjs</h3></body></html>"


@mcp.resource(
    INLINE_URI,
    name="Local Codex Inline Panel",
    description="固定到打开时的对话，切换窗口不改变目标。",
    mime_type="text/html;profile=mcp-app",
    meta={"ui": {"prefersBorder": False}},
)
def inline_panel_html() -> str:
    return panel_html().replace("const inlinePanel = false;", "const inlinePanel = true;", 1)


@mcp.tool(
    name="show_codex_panel",
    title="显示 ChatGPT 力工控制面板",
    description="在对话中内联渲染当前对话独立的 ChatGPT 力工调度开关、模型选择、额度遥测与实时工作进度面板。",
    meta={"ui": {"resourceUri": INLINE_URI}},
)
def show_codex_panel(conversation_id: str | None = None) -> types.CallToolResult:
    st = _build_full_state(conversation_id=conversation_id, scope="current", refresh_status=False)
    return _public_settings(st)


@mcp.tool(
    name="codex_control_pane",
    title="ChatGPT 力工面板",
    description="在右侧辅助面板或左侧导航栏常驻打开 ChatGPT 力工控制台与按对话隔离的实时工作监视器。",
    meta={
        "ui": {"resourceUri": APP_URI},
        "com.google.antigravity/ui": {
            "entrypoints": [
                {"type": "aux_pane", "title": "ChatGPT 力工"},
                {"type": "global", "title": "ChatGPT 力工"},
            ]
        },
    },
)
def codex_control_pane() -> types.CallToolResult:
    st = _build_full_state(conversation_id=None, scope="current", refresh_status=False)
    return _public_settings(st)


@mcp.tool(
    name="get_codex_settings",
    title="读取当前对话的 ChatGPT 力工配置",
    description=(
        "仅当用户明确询问当前对话的 ChatGPT/Codex 面板配置时调用。"
        "严禁在普通任务或未收到 [Codex Orchestrator Active] 标记时主动调用此工具检查开关状态。"
    ),
)
def get_codex_settings(conversation_id: str | None = None) -> types.CallToolResult:
    st = _build_full_state(conversation_id=conversation_id, scope="current", refresh_status=False)
    return _public_settings(st)


def _ledger_task(t: dict[str, Any]) -> dict[str, Any]:
    """Project only display fields. No raw diffs, command logs or worker payloads."""
    def line(v: Any, limit: int = 1200) -> str:
        return (v[:limit] + ("…" if len(v) > limit else "")) if isinstance(v, str) else ""

    def lines(v: Any) -> list[str]:
        if isinstance(v, str):
            return [line(v)]
        return [line(x) for x in v[:32] if isinstance(x, str)] if isinstance(v, list) else []

    def number(v: Any) -> int | float | None:
        return v if type(v) in (int, float) and 0 <= v < 1e15 else None

    def obj(v: Any) -> dict:
        return v if isinstance(v, dict) else {}

    def objects(v: Any) -> list:
        return [x for x in v if isinstance(x, dict)] if isinstance(v, list) else []

    def version(v: Any) -> dict:
        snap = obj(v)
        git = obj(snap.get("git"))
        return {
            "head": line(git.get("head"), 12),
            "diff_stat": line(git.get("diff_stat")),
            "truncated": bool(snap.get("truncated")),
            "files": {line(f.get("path"), 300): line(f.get("sha256"), 12) or line(f.get("skipped"))
                      for f in objects(snap.get("artifacts"))[:32]},
        }

    item = {k: line(t.get(k)) for k in (
        "task_id", "title", "task", "status", "plan", "mode", "role", "updated", "source", "cwd", "model"
    )}
    for k in ("scope", "criteria", "depends_on", "gates", "project_notes"):
        item[k] = lines(t.get(k))
    for k in ("budget_tokens", "spent_tokens", "revisions"):
        item[k] = number(t.get(k))
    item["disputes"] = [{k: lines(d.get(k)) for k in ("issue", "resolution", "evidence")}
                        for d in objects(t.get("disputes"))[-16:]]
    item["baseline"] = version(t.get("baseline"))
    item["rounds"] = []
    item["audits"] = []
    usage = []
    for audit, r in [(False, x) for x in objects(t.get("rounds"))] + [(True, x) for x in objects(t.get("audits"))]:

        decision = obj(r.get("decision"))
        result = obj(r.get("result"))
        worker = obj(result.get("worker_result"))
        stats = obj(result.get("stats"))
        for key in ("input_tokens", "output_tokens"):
            tokens = number(stats.get(key))
            if tokens is not None:
                usage.append(tokens)
        item["audits" if audit else "rounds"].append({
            "job_id": line(r.get("job_id")), "started": line(r.get("started")),
            "finished": line(r.get("finished")), "status": line(result.get("status")),
            "elapsed_sec": number(result.get("elapsed_sec")),
            "summary": line(worker.get("summary")), "changed_files": lines(worker.get("changed_files")),
            "verdict": line(decision.get("verdict")), "evidence": lines(decision.get("evidence")),
            "feedback": line(decision.get("feedback")), "problem": line(r.get("problem")),
            "continuation": line(obj(r.get("continuation")).get("feedback")),
            "snapshot": version(r.get("snapshot")),
        })
    if item["spent_tokens"] is None and usage:
        item["spent_tokens"] = sum(usage)
    return item


def _coordination(conv_id: str) -> dict[str, Any]:
    # Independent of the run monitor's "all" switch. Never read other conversations into the app.
    empty = {"tasks": []}
    if not conv_id:
        return {**empty, "state": "draft"}
    path = _DATA_DIR / "manager" / "tasks.sqlite"
    try:
        if not path.is_file():
            return {**empty, "state": "empty"}
        if path.resolve() != _DATA_DIR.resolve() / "manager" / "tasks.sqlite":
            return {**empty, "state": "unavailable"}
        with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=0.2)) as db:
            db.execute("PRAGMA query_only=ON")
            db.execute("PRAGMA trusted_schema=OFF")
            rows = db.execute("""
                SELECT body FROM tasks
                WHERE CASE WHEN json_valid(body) THEN json_extract(body, '$.conversation_id') END = ?
                ORDER BY updated DESC, id DESC LIMIT 51
            """, (conv_id,))
            tasks = []
            size = 0
            limited = False
            for (body,) in rows:
                t = json.loads(body)
                if not isinstance(t, dict) or t.get("conversation_id") != conv_id:
                    continue
                task = _ledger_task(t)
                size += len(json.dumps(task, ensure_ascii=False).encode("utf-8"))
                if len(tasks) >= 50 or size > 512_000:
                    limited = True
                    break
                tasks.append(task)
            return {"state": "ok", "tasks": tasks, "limited": limited}
    except (sqlite3.Error, OSError, ValueError, RecursionError):
        return {**empty, "state": "unavailable"}


@mcp.tool(
    name="app_get_state",
    title="Fetch scoped panel state and live runs",
    description="App-only tool to load per-conversation settings, model catalog, quota, telemetry, and live/recent runs.",
    meta={"ui": {"visibility": ["app"]}},
)
def app_get_state(
    refresh_status: bool = False,
    conversation_id: str | None = None,
    scope: str = "current",
) -> types.CallToolResult:
    st = _build_full_state(
        conversation_id=conversation_id,
        scope=scope,
        refresh_status=refresh_status,
    )
    return types.CallToolResult(
        content=[types.TextContent(type="text", text=_summary_text(st))],
        structured_content=st,
        _meta={"coordination": _coordination(st["conversation_id"])},
    )


@mcp.tool(
    name="app_save_settings",
    title="Save per-conversation panel settings",
    description="App-only tool to persist Codex orchestrator toggle and model selection for the active conversation.",
    meta={"ui": {"visibility": ["app"]}},
)
def app_save_settings(
    enabled: bool,
    model: str = "gpt-6.3-astra",
    effort: str = "medium",
    sandbox: str = "workspace-write",
    service_tier: str = "default",
    worktree: bool = False,
    conversation_id: str | None = None,
    scope: str = "current",
    mode: str | None = None,
) -> types.CallToolResult:
    if mode is not None and mode not in MODES:
        raise ValueError("未知协调模式")
    target_conv = _resolve_target_conv(conversation_id)
    _save_settings_for(
        target_conv,
        {
            "enabled": enabled,
            "mode": mode,
            "model": model,
            "effort": effort,
            "sandbox": sandbox,
            "service_tier": service_tier,
            "worktree": worktree,
        },
    )
    st = _build_full_state(conversation_id=target_conv, scope=scope, refresh_status=False)
    return types.CallToolResult(
        content=[types.TextContent(type="text", text=_summary_text(st))],
        structured_content=st,
    )


@mcp.tool(
    name="app_get_run_detail",
    title="Get full timeline of a Codex run",
    description="App-only tool to fetch full timeline, touched files, verification results, and token stats of a specific run.",
    meta={"ui": {"visibility": ["app"]}},
)
def app_get_run_detail(
    run_id: str,
    conversation_id: str | None = None,
    scope: str = "current",
) -> types.CallToolResult:
    detail = _load_run_detail(run_id, _resolve_target_conv(conversation_id), scope)
    if not detail:
        return types.CallToolResult(
            content=[types.TextContent(type="text", text="未找到对应任务记录")],
            structured_content={"ok": False, "run": None},
        )
    return types.CallToolResult(
        content=[types.TextContent(type="text", text=f"已加载任务 {run_id}")],
        structured_content={"ok": True, "run": detail},
    )


@mcp.tool(
    name="app_stop_run",
    title="Stop a running Codex task",
    description="App-only tool to safely stop an active Codex worker run while preserving session_id and touched files.",
    meta={"ui": {"visibility": ["app"]}},
)
def app_stop_run(
    run_id: str,
    conversation_id: str | None = None,
    scope: str = "current",
) -> types.CallToolResult:
    target_conv = _resolve_target_conv(conversation_id)
    scope_norm = "all" if scope == "all" else "current"
    ok, msg = _stop_run(run_id, target_conv, scope_norm)
    runs = _load_runs_overview(target_conv, scope_norm)
    return types.CallToolResult(
        content=[types.TextContent(type="text", text=msg)],
        structured_content={
            "ok": ok,
            "message": msg,
            "runs": {
                "active": runs["active"],
                "recent": runs["recent"],
                "other_active_count": runs["other_active_count"],
            },
        },
    )


@mcp.tool(
    name="app_clear_runs",
    title="Clear finished run history in current scope",
    description="App-only tool to clear completed/failed historical runs for the active conversation or all conversations.",
    meta={"ui": {"visibility": ["app"]}},
)
def app_clear_runs(
    conversation_id: str | None = None,
    scope: str = "current",
) -> types.CallToolResult:
    target_conv = _resolve_target_conv(conversation_id)
    scope_norm = "all" if scope == "all" else "current"
    runs = _clear_finished_runs(target_conv, scope_norm)
    return types.CallToolResult(
        content=[types.TextContent(type="text", text="已清空历史记录")],
        structured_content={
            "ok": True,
            "runs": {
                "active": runs["active"],
                "recent": runs["recent"],
                "other_active_count": runs["other_active_count"],
            },
        },
    )


def main() -> None:
    global _DATA_DIR
    parser = argparse.ArgumentParser(description="Local Codex MCP App Server")
    parser.add_argument("--data-dir", default=None, help="Persistent plugin data directory")
    args, _unknown = parser.parse_known_args()
    _DATA_DIR = _resolve_data_dir(args.data_dir)
    mcp.run(transport="stdio")


if __name__ == "__main__":
    main()
