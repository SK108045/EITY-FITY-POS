#!/usr/bin/env bash
set -Eeuo pipefail

APP_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$APP_ROOT/capacitor"
DATA_BASE="${XDG_DATA_HOME:-$HOME/.local/share}"
DATA_ROOT="$DATA_BASE/OraforgePOS"
POS_URL="http://localhost:3000/pos"
HEALTH_URL="http://127.0.0.1:3000/api/local/health"

fail() { printf 'Oraforge POS: %s\n' "$*" >&2; exit 1; }

[[ -f "$APP_DIR/dev-server.js" && -f "$APP_DIR/sqlite-store.js" ]] || fail "Could not find the local POS server files. Keep the complete repository together."
[[ -f "$APP_DIR/www/sqlite-bridge.js" && -f "$APP_DIR/www/sqlite-desktop.js" ]] || fail "The browser SQLite bridge files are missing."

[[ -f "$APP_ROOT/tools/ensure-node.sh" ]] || fail "The portable Node bootstrap is missing."
mkdir -p "$DATA_ROOT/logs" "$DATA_ROOT/backups" "$DATA_ROOT/runtime"
chmod 700 "$DATA_ROOT" "$DATA_ROOT/logs" "$DATA_ROOT/backups" "$DATA_ROOT/runtime" 2>/dev/null || true
NODE_BIN="$(bash "$APP_ROOT/tools/ensure-node.sh" "$DATA_ROOT")" || fail "Could not prepare the local Node runtime."
[[ -x "$NODE_BIN" ]] || fail "The local Node runtime is not executable."

health_pid() {
  "$NODE_BIN" -e 'fetch(process.argv[1]).then(async r => { if (!r.ok) process.exit(1); const h=await r.json(); if (h.app!=="oraforge-pos" || h.storage!=="sqlite" || !Number.isInteger(h.pid)) process.exit(1); console.log(h.pid); }).catch(() => process.exit(1));' "$HEALTH_URL" 2>/dev/null
}

port_is_free() {
  "$NODE_BIN" -e 'const net=require("node:net"); const s=net.createServer(); s.once("error",()=>process.exit(1)); s.listen(3000,"127.0.0.1",()=>s.close(()=>process.exit(0)));' >/dev/null 2>&1
}

running_pid="$(health_pid 2>/dev/null || true)"
if [[ -n "$running_pid" ]]; then
  [[ -r "/proc/$running_pid/cmdline" ]] || fail "A different Oraforge server is responding on port 3000. Close it before starting this copy."
  server_cwd="$(readlink -f "/proc/$running_pid/cwd" 2>/dev/null || true)"
  server_cmd="$(tr '\0' ' ' < "/proc/$running_pid/cmdline")"
  [[ "$server_cwd" == "$APP_DIR" && "$server_cmd" == *"dev-server.js"* ]] || fail "Port 3000 is serving another POS copy. Close that server before starting this copy."
else
  port_is_free || fail "Port 3000 is already in use by another application. Close it, then start Oraforge POS again."
  export POS_DESKTOP=1
  export PORT=3000
  export POS_PORT=3000
  export POS_DATA_DIR="$DATA_ROOT"
  export POS_BACKUP_DIR="$DATA_ROOT/backups"
  export POS_BUILD="linux-sqlite"
  export POS_INSTANCE="$(cat /proc/sys/kernel/random/uuid 2>/dev/null || printf '%s-%s-%s' "$(date +%s)" "$$" "$RANDOM")"

  (
    cd "$APP_DIR"
    nohup "$NODE_BIN" dev-server.js >>"$DATA_ROOT/server.log" 2>&1 &
    echo $! >"$DATA_ROOT/server.pid"
  )

  ready=0
  for _ in $(seq 1 80); do
    if [[ -n "$(health_pid 2>/dev/null || true)" ]]; then ready=1; break; fi
    sleep 0.25
  done
  [[ "$ready" -eq 1 ]] || fail "The local POS server did not become ready. Check $DATA_ROOT/server.log."
fi

if command -v xdg-open >/dev/null 2>&1; then
  xdg-open "$POS_URL" >/dev/null 2>&1 &
else
  printf 'POS is ready at %s (install xdg-utils to open it automatically).\n' "$POS_URL"
fi
