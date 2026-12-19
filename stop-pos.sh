#!/usr/bin/env bash
set -Eeuo pipefail

command -v node >/dev/null 2>&1 || {
  printf 'Oraforge POS: Node.js is required to stop the local server.\n' >&2
  exit 1
}

node - http://127.0.0.1:3000/api/local/health <<'NODE'
const healthUrl = process.argv[2];

async function main() {
  let response;
  try {
    response = await fetch(healthUrl);
  } catch {
    console.log('Oraforge POS is not running.');
    return;
  }

  if (!response.ok) {
    console.log('Oraforge POS is not running.');
    return;
  }

  const health = await response.json();
  if (health.app !== 'oraforge-pos' || health.storage !== 'sqlite' || !health.instance) {
    console.error('Port 3000 is not serving the local SQLite POS. No process was stopped.');
    process.exitCode = 1;
    return;
  }

  const stopUrl = new URL('/api/local/stop', healthUrl);
  const stopped = await fetch(stopUrl, {
    method: 'POST',
    headers: { 'X-POS-Instance': health.instance }
  });

  if (!stopped.ok) {
    console.error('The local POS server refused the stop request.');
    process.exitCode = 1;
    return;
  }

  console.log('Oraforge POS server stopped.');
}

main().catch(error => {
  console.error('Could not stop Oraforge POS: ' + error.message);
  process.exitCode = 1;
});
NODE
