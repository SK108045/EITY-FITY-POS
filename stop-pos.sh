#!/usr/bin/env bash
set -Eeuo pipefail

APP_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$APP_ROOT/capacitor"

command -v node >/dev/null 2>&1 || {
  printf 'Oraforge POS: Node.js is required to stop the local server.\n' >&2
  exit 1
}

health_url="http://127.0.0.1:3000/api/local/health"
health_record="$(node -e 'fetch(process.argv[1]).then(async r => { if (!r.ok) process.exit(1); const h=await r.json(); console.log([h.app,h.storage,h.pid,h.instance].join("|")); }).catch(() => process.exit(1));' "$health_url" 2>/dev/null)" || {
  echo "Oraforge POS is not running."
  exit 0
}

IFS='|' read -r app storage pid instance <<< "$health_record"
if [[ "$app" != "oraforge-pos" || "$storage" != "sqlite" || ! "$pid" =~ ^[0-9]+$ || -z "$instance" ]]; then
  echo "Port 3000 is not serving the local SQLite POS. No process was stopped." >&2
  exit 1
fi

process_cmdline="/proc/$pid/cmdline"
[[ -r "$process_cmdline" ]] || {
  echo "The responding server process could not be verified. No process was stopped." >&2
  exit 1
}
server_cwd="$(readlink -f "/proc/$pid/cwd" 2>/dev/null || true)"
server_cmd="$(tr '\0' ' ' < "$process_cmdline")"
if [[ "$server_cwd" != "$APP_DIR" || "$server_cmd" != *"dev-server.js"* ]]; then
  echo "The server belongs to another folder. No process was stopped." >&2
  exit 1
fi

node -e 'fetch(process.argv[1], {method:"POST", headers:{"X-POS-Instance":process.argv[2]}}).then(r => { if (!r.ok) { console.error("The local POS server refused the stop request."); process.exitCode=1; } else { console.log("Oraforge POS server stopped."); } }).catch(e => { console.error(e.message); process.exitCode=1; });' \
  "http://127.0.0.1:3000/api/local/stop" "$instance"
