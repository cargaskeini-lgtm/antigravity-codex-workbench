#!/usr/bin/env python3
"""PreInvocation hook: 按 conversationId 独立读取配置，并在关闭后显式撤销历史激活态。"""

from __future__ import annotations

import json
import os
import re
import sys
import time
from pathlib import Path
from typing import Any

PLUGIN_ROOT = Path(__file__).resolve().parent.parent

EFFORT_ZH_LABELS: dict[str, str] = {
    "none": "关闭",
    "minimal": "极轻",
    "low": "轻度",
    "medium": "中",
    "high": "高",
    "xhigh": "极高",
    "max": "Max",
    "ultra": "Ultra",
    "persistent": "持久",
}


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


def _prune_hook_state(state: dict[str, str], keep_key: str) -> dict[str, str]:
    if len(state) <= 100:
        return state
    items = list(state.items())
    pruned = dict(items[-99:])
    if keep_key and keep_key in state:
        pruned[keep_key] = state[keep_key]
    return pruned


def resolve_data_dir() -> Path:
    plugin_data = os.environ.get("PLUGIN_DATA", "").strip()
    if plugin_data and "${PLUGIN_DATA}" not in plugin_data:
        return Path(plugin_data)
    return Path.home() / ".gemini" / "antigravity" / "plugin_data" / "local-codex"


def _atomic_write(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    try:
        tmp.replace(path)
    except OSError:
        path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.unlink(missing_ok=True)


def _load_hook_state(path: Path) -> dict[str, str]:
    if not path.is_file():
        return {}
    try:
        d = json.loads(path.read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}


def _resolve_conversation_config(sf: Path, conv_id: str) -> dict[str, Any] | None:
    if not sf.is_file():
        return None
    try:
        raw = json.loads(sf.read_text(encoding="utf-8"))
    except Exception:
        return None
    if not isinstance(raw, dict):
        return None

    # 严格要求 v2 按对话隔离格式；遇到旧版平铺格式一律视为默认关闭，避免跨对话串联
    if raw.get("version") != 2 and "conversations" not in raw:
        return None

    convs = raw.get("conversations")
    if not isinstance(convs, dict):
        convs = {}

    if conv_id and isinstance(convs.get(conv_id), dict):
        return convs[conv_id]

    # 若用户在「新建对话」界面刚拨动过草稿开关（10 分钟内有效），自动认领绑定到本对话
    draft = raw.get("draft")
    if conv_id and isinstance(draft, dict):
        draft_ts = draft.get("updated_epoch")
        if isinstance(draft_ts, (int, float)) and (time.time() - draft_ts) <= 600:
            claimed = dict(draft)
            convs[conv_id] = claimed
            raw["conversations"] = convs
            raw["draft"] = None
            try:
                _atomic_write(sf, raw)
            except Exception:
                pass
            return claimed

    return None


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
    return PLAN_LABELS.get(key) or key.replace("_", " ").replace("-", " ").title()


def _window_label(window_minutes: Any) -> str:
    mins = int(window_minutes or 0)
    if mins <= 0:
        return ""
    if mins <= 60:
        return f"{mins}分钟"
    if mins < 1440:
        return f"{round(mins / 60)}小时"
    if mins == 1440:
        return "24小时"
    if 8640 <= mins <= 11520:
        return "本周"
    return f"{max(1, round(mins / 1440))}天"


def _check_quota_exhausted() -> tuple[str, str]:
    """快速检测当前订阅套餐与额度是否已耗尽（自动适配 Pro 100/Pro 200/Plus 等单/双窗口）。返回 (plan_label, warn_text)。"""
    sessions_dir = Path.home() / ".codex" / "sessions"
    if not sessions_dir.is_dir():
        return "ChatGPT", ""
    now = time.time()
    try:
        files = sorted(sessions_dir.rglob("*.jsonl"), key=lambda p: p.stat().st_mtime, reverse=True)[:6]
        for f in files:
            size = f.stat().st_size
            with f.open("rb") as fp:
                if size > 524288:
                    fp.seek(size - 524288)
                chunk = fp.read().decode("utf-8", errors="replace")
            for line in reversed(chunk.splitlines()):
                if "rate_limits" not in line or not line.startswith("{"):
                    continue
                try:
                    obj = json.loads(line)
                except Exception:
                    continue
                rl = (obj.get("payload") or {}).get("rate_limits") if isinstance(obj, dict) else None
                if not isinstance(rl, dict):
                    continue
                plan_lbl = _format_plan_label(rl.get("plan_type"))
                credits = rl.get("credits") if isinstance(rl.get("credits"), dict) else {}
                if credits.get("unlimited"):
                    return plan_lbl, ""
                for key in ("primary", "secondary"):
                    w = rl.get(key)
                    if not isinstance(w, dict):
                        continue
                    used = w.get("used_percent")
                    ra = w.get("resets_at")
                    if isinstance(used, (int, float)) and used >= 99.5 and isinstance(ra, (int, float)) and ra > now:
                        mins = max(1, int((ra - now) // 60))
                        days, rem_m = divmod(mins, 1440)
                        h, m = divmod(rem_m, 60)
                        if days:
                            wait_str = f"{days}d {h}h"
                        elif h:
                            wait_str = f"{h}h {m}m"
                        else:
                            wait_str = f"{m}m"
                        w_lbl = _window_label(w.get("window_minutes"))
                        return (
                            plan_lbl,
                            f"\n- ⚠️ 额度预警：检测到 {plan_lbl} {w_lbl}额度已接近/达到上限（约 {wait_str} 后重置），若 Codex 返回 `rate_limited` 请立即停止重试并由 Gemini 4 直接接管完成。",
                        )
                return plan_lbl, ""
    except Exception:
        pass
    return "ChatGPT", ""


def main() -> None:
    try:
        raw_in = sys.stdin.read()
        payload = json.loads(raw_in) if raw_in.strip() else {}
    except Exception:
        payload = {}

    invocation_num = payload.get("invocationNum")
    if isinstance(invocation_num, int) and invocation_num > 1:
        print("{}")
        return

    conv_id = str(payload.get("conversationId") or "").strip()
    if not re.fullmatch(r"[a-zA-Z0-9_.-]{1,160}", conv_id):
        print("{}")
        return
    data_dir = resolve_data_dir()
    sf = data_dir / "settings.json"
    hs_path = data_dir / "hook_state.json"

    cfg = _resolve_conversation_config(sf, conv_id)
    is_enabled = bool(cfg and cfg.get("enabled") is True)
    hook_state = _load_hook_state(hs_path)
    prev_state = hook_state.get(conv_id, "") if conv_id else ""

    if not is_enabled:
        # 若该对话此前曾被注入过 Active，关闭后必须显式注入一次 Disabled 覆盖历史轨迹
        if conv_id and prev_state == "active":
            hook_state[conv_id] = "disabled"
            hook_state = _prune_hook_state(hook_state, conv_id)
            try:
                _atomic_write(hs_path, hook_state)
            except Exception:
                pass
            cancel_msg = (
                f"[Codex Orchestrator Disabled] 用户已关闭当前对话（`{conv_id[:8]}`）的 ChatGPT 力工模式。"
                "历史对话中之前的 `[Codex Orchestrator Active]` 已全部失效！严禁再调用 `codex_worker.py` 或委派给 Codex，"
                "请完全由 Gemini 4 独立完成当前及后续任务。"
            )
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
            print(json.dumps({"injectSteps": [{"systemMessage": {"systemMessage": cancel_msg}}]}, ensure_ascii=False))
            return
        print("{}")
        return

    if conv_id and prev_state != "active":
        hook_state[conv_id] = "active"
        hook_state = _prune_hook_state(hook_state, conv_id)
        try:
            _atomic_write(hs_path, hook_state)
        except Exception:
            pass

    model = cfg.get("model") or _read_codex_default_model()
    effort = cfg.get("effort") or "medium"
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9./_:-]{0,127}", str(model)):
        model = "default"
    if not re.fullmatch(r"[a-z0-9_-]{1,32}", str(effort)):
        effort = "medium"
    mode = cfg.get("mode", "auto")
    if mode not in ("auto","quick","standard","rigorous","research","parallel","expert","economy"):
        mode = "auto"
    effort_zh = EFFORT_ZH_LABELS.get(effort, effort)
    sandbox = cfg.get("sandbox") or "workspace-write"
    if sandbox not in ("workspace-write","read-only","danger-full-access"):
        sandbox = "read-only"
    service_tier = str(cfg.get("service_tier") or "default").strip().lower()
    worktree = bool(cfg.get("worktree", False))
    worker_script = str(PLUGIN_ROOT / "skills" / "codex-worker" / "scripts" / "codex_worker.py")
    plan_label, quota_warn = _check_quota_exhausted()
    tier_line = f"\n- 服务速度档位: `{service_tier}`（透传 `--service-tier {service_tier}`）" if service_tier in ("fast", "flex") else ""
    long_run_hint = (
        "\n- ⏱️ 深度档位提示：当前为高强度/持久思考档位，单轮可能耗时较长，请将 `NotificationTimeoutSeconds` 设为 480~600s 并耐心等待完成通知。"
        if effort in ("max", "ultra", "persistent")
        else ""
    )

    msg = (
        f"[Codex Orchestrator Active] 用户已在当前对话（`{conv_id if conv_id else 'current'}`）的「ChatGPT 力工调度」面板中开启 ChatGPT 执行模式（当前订阅：`{plan_label}`）。\n"
        f"- 协作模式: {mode}。严谨、科研、专家模式需独立盲审。\n"
        f"- 选定模型: `{model}`\n"
        f"- 思考档位: `{effort}`（{effort_zh}）{tier_line}\n"
        f"- 沙箱模式: `{sandbox}`\n"
        f"- Git Worktree 隔离: `{'true' if worktree else 'false'}`\n"
        f"- 调度脚本: `{worker_script}`{long_run_hint}{quota_warn}\n"
        "执行规则：对于需要改代码、写文件、批量重构、生成脚本或繁重实现的实质性任务，"
        "请遵循 `gemini-manager` Skill，由你（Gemini）先核对原始需求和输入，拆分任务并列出验收标准。blind_required 时用 codex_blind_review 另开只读审查。"
        "调用 codex_assign 并在每次经理工具调用中传同一完整 conversation_id，插件读取本对话设置。交付物写明相对文件名，优先给可执行的客观 checks。用 codex_inspect 获取 gates 与 review_id。遇 disputed 先核对证据，用 codex_resolve 裁决。独立实查后以逐条 PASS | 方法 | 结果 和最新 review_id 调用 codex_decide，未通过不得批准。"
        "若用户只是纯提问、闲聊、或要求打开/调整控制面板，则直接回复或调用 `show_codex_panel` 即可，无需强行派单。"
    )

    out = {
        "injectSteps": [
            {
                "systemMessage": {
                    "systemMessage": msg,
                }
            }
        ]
    }
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
