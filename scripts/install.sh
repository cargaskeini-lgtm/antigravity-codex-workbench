#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
TARGET_DIR="${HOME}/.gemini/config/plugins/local-codex"
DATA_DIR="${HOME}/.gemini/antigravity/plugin_data/local-codex"
SKIP_VENV=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target-dir)
      TARGET_DIR="$2"
      shift 2
      ;;
    --data-dir)
      DATA_DIR="$2"
      shift 2
      ;;
    --skip-venv)
      SKIP_VENV=1
      shift
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

NODE_BIN="$(command -v node || true)"
if [[ -z "${NODE_BIN}" ]]; then
  echo "Error: Node.js 20+ is required on PATH." >&2
  exit 1
fi

PYTHON_BIN="$(command -v python3 || command -v python || true)"
if [[ -z "${PYTHON_BIN}" ]]; then
  echo "Error: Python 3.10+ is required on PATH." >&2
  exit 1
fi

mkdir -p "${TARGET_DIR}" "${DATA_DIR}"

COPY_ITEMS=(
  plugin.json
  hooks.json
  mcp_config.json
  README.md
  LICENSE
  THIRD-PARTY-NOTICES.md
  requirements.txt
  agents
  assets
  hooks
  mcp
  rules
  server
  sidecars
  skills
  upstream
)

for item in "${COPY_ITEMS[@]}"; do
  if [[ -e "${REPO_ROOT}/${item}" ]]; then
    rm -rf "${TARGET_DIR:?}/${item}"
    cp -R "${REPO_ROOT}/${item}" "${TARGET_DIR}/${item}"
  fi
done

VENV_DIR="${DATA_DIR}/runtime-2.4.1"
VENV_PYTHON="${VENV_DIR}/bin/python"
RUNTIME_PYTHON="${PYTHON_BIN}"

if [[ "${SKIP_VENV}" -eq 0 ]]; then
  if [[ ! -x "${VENV_PYTHON}" ]]; then
    echo "[antigravity-codex-workbench] Creating isolated Python runtime at ${VENV_DIR} ..."
    "${PYTHON_BIN}" -m venv "${VENV_DIR}"
  fi
  echo "[antigravity-codex-workbench] Installing Python dependencies (mcp>=1.9.0) ..."
  "${VENV_PYTHON}" -m pip install --upgrade --quiet -r "${REPO_ROOT}/requirements.txt"
  RUNTIME_PYTHON="${VENV_PYTHON}"
elif [[ -x "${VENV_PYTHON}" ]]; then
  RUNTIME_PYTHON="${VENV_PYTHON}"
fi

"${RUNTIME_PYTHON}" - "${TARGET_DIR}" "${NODE_BIN}" "${RUNTIME_PYTHON}" <<'PY'
import json
import pathlib
import sys

target = pathlib.Path(sys.argv[1]).resolve()
node_bin = sys.argv[2]
py_bin = sys.argv[3]

hooks = {
    "codex-state-injector": {
        "PreInvocation": [
            {
                "type": "command",
                "command": f'"{py_bin}" -I -X utf8 "{target / "hooks" / "inject_codex_state.py"}"',
                "timeout": 5,
            }
        ]
    }
}
(target / "hooks.json").write_text(json.dumps(hooks, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

mcp = {
    "mcpServers": {
        "bridge": {
            "command": node_bin,
            "args": [str(target / "server" / "codex-mcp-server.mjs")],
            "cwd": str(target / "server"),
        },
        "codex-panel": {
            "command": py_bin,
            "args": [
                "-I",
                str(target / "server" / "codex_mcp_app.py"),
                "--data-dir",
                "${PLUGIN_DATA}",
            ],
            "cwd": str(target / "server"),
        },
        "codex-subagent": {
            "command": node_bin,
            "args": [str(target / "mcp" / "launch.mjs")],
            "cwd": str(target),
        },
    }
}
(target / "mcp_config.json").write_text(json.dumps(mcp, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

sidecar = {
    "command": node_bin,
    "args": [str(target / "sidecars" / "codex_capsule" / "server.mjs")],
    "description": "Mounts a compact ChatGPT/Codex worker toggle & model picker capsule into the Antigravity composer footer.",
    "display_name": "Codex 底部胶囊",
    "has_web_ui": False,
    "restart_policy": "always",
}
(target / "sidecars" / "codex_capsule" / "sidecar.json").write_text(
    json.dumps(sidecar, ensure_ascii=False, indent=2) + "\n",
    encoding="utf-8",
)
PY

echo ""
echo "[antigravity-codex-workbench] Installation complete!"
echo "  Plugin Dir : ${TARGET_DIR}"
echo "  Node.js    : ${NODE_BIN}"
echo "  Python     : ${RUNTIME_PYTHON}"
echo ""
echo "Next steps:"
echo "  1. Ensure OpenAI Codex CLI is signed in: codex login status"
echo "  2. Restart Antigravity and enable 'local-codex' in Plugins."
