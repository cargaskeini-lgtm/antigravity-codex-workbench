#!/usr/bin/env bash
set -euo pipefail

TARGET_DIR="${HOME}/.gemini/config/plugins/local-codex"
DATA_DIR="${HOME}/.gemini/antigravity/plugin_data/local-codex"
PURGE_DATA=0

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
    --purge-data)
      PURGE_DATA=1
      shift
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if [[ -d "${TARGET_DIR}" ]]; then
  rm -rf "${TARGET_DIR}"
  echo "[antigravity-codex-workbench] Removed plugin directory: ${TARGET_DIR}"
else
  echo "[antigravity-codex-workbench] Plugin directory not found: ${TARGET_DIR}"
fi

if [[ "${PURGE_DATA}" -eq 1 ]]; then
  if [[ -d "${DATA_DIR}" ]]; then
    rm -rf "${DATA_DIR}"
    echo "[antigravity-codex-workbench] Purged plugin data directory: ${DATA_DIR}"
  else
    echo "[antigravity-codex-workbench] Data directory not found: ${DATA_DIR}"
  fi
else
  echo "[antigravity-codex-workbench] Preserved plugin data directory: ${DATA_DIR} (pass --purge-data to remove)"
fi

echo "[antigravity-codex-workbench] Uninstall complete. Restart Antigravity to refresh plugin list."
