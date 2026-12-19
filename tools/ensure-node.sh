#!/usr/bin/env bash
set -Eeuo pipefail

DATA_ROOT="$1"
NODE_VERSION="v24.24.0"
MIN_VERSION="24.24.0"
RUNTIME_DIR="$DATA_ROOT/runtime"

version_at_least() {
  local value="$1"
  local major minor patch min_major min_minor min_patch
  value="$(printf '%s' "$value" | sed 's/^v//')"
  IFS='.' read -r major minor patch <<< "$value"
  IFS='.' read -r min_major min_minor min_patch <<< "$MIN_VERSION"
  [[ -n "$major" ]] || major=0
  [[ -n "$minor" ]] || minor=0
  [[ -n "$patch" ]] || patch=0
  if (( major > min_major )); then return 0; fi
  if (( major < min_major )); then return 1; fi
  if (( minor > min_minor )); then return 0; fi
  if (( minor < min_minor )); then return 1; fi
  (( patch >= min_patch ))
}

SYSTEM_NODE="$(command -v node 2>/dev/null || true)"
if [[ -n "$SYSTEM_NODE" ]]; then
  SYSTEM_VERSION="$("$SYSTEM_NODE" --version 2>/dev/null || true)"
  if version_at_least "$SYSTEM_VERSION" && "$SYSTEM_NODE" -e 'require("node:sqlite")' >/dev/null 2>&1; then
    printf '%s\n' "$SYSTEM_NODE"
    exit 0
  fi
fi

case "$(uname -s)" in
  Linux) ;;
  *) printf 'Oraforge POS: automatic Node runtime download supports Linux only.\n' >&2; exit 1 ;;
esac

case "$(uname -m)" in
  x86_64|amd64)
    ARCH="x64"
    SHA256="e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17"
    ;;
  aarch64|arm64)
    ARCH="arm64"
    SHA256="1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31"
    ;;
  *)
    printf 'Oraforge POS: unsupported Linux CPU architecture: %s\n' "$(uname -m)" >&2
    exit 1
    ;;
esac

NODE_BIN="$RUNTIME_DIR/node-$NODE_VERSION-linux-$ARCH/bin/node"
if [[ -x "$NODE_BIN" ]] && "$NODE_BIN" --version 2>/dev/null | grep -Fxq "$NODE_VERSION" && "$NODE_BIN" -e 'require("node:sqlite")' >/dev/null 2>&1; then
  printf '%s\n' "$NODE_BIN"
  exit 0
fi

command -v curl >/dev/null 2>&1 || { printf 'Oraforge POS: curl is required to download the verified Node runtime on first launch.\n' >&2; exit 1; }
command -v tar >/dev/null 2>&1 || { printf 'Oraforge POS: tar is required to unpack the Node runtime.\n' >&2; exit 1; }
command -v sha256sum >/dev/null 2>&1 || { printf 'Oraforge POS: sha256sum is required to verify the Node runtime.\n' >&2; exit 1; }

mkdir -p "$RUNTIME_DIR"
TMP_DIR="$RUNTIME_DIR/.node-install-$$"
ARCHIVE="node-$NODE_VERSION-linux-$ARCH.tar.xz"
URL="https://nodejs.org/dist/$NODE_VERSION/$ARCHIVE"
mkdir -p "$TMP_DIR"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT

printf 'Oraforge POS: downloading the verified Node.js %s runtime (first launch only)...\n' "$NODE_VERSION" >&2
curl -fL --retry 3 --retry-all-errors --connect-timeout 20 --max-time 900 "$URL" -o "$TMP_DIR/$ARCHIVE"
printf '%s  %s\n' "$SHA256" "$TMP_DIR/$ARCHIVE" | sha256sum -c - >/dev/null

mkdir -p "$TMP_DIR/unpacked"
tar -xJf "$TMP_DIR/$ARCHIVE" --strip-components=1 -C "$TMP_DIR/unpacked"
test -x "$TMP_DIR/unpacked/bin/node" || { printf 'Oraforge POS: downloaded Node runtime is missing node.\n' >&2; exit 1; }
"$TMP_DIR/unpacked/bin/node" --version | grep -Fxq "$NODE_VERSION" || { printf 'Oraforge POS: downloaded Node runtime version did not match.\n' >&2; exit 1; }
"$TMP_DIR/unpacked/bin/node" -e 'require("node:sqlite")' >/dev/null 2>&1 || { printf 'Oraforge POS: downloaded Node runtime does not provide SQLite.\n' >&2; exit 1; }

FINAL_DIR="$RUNTIME_DIR/node-$NODE_VERSION-linux-$ARCH"
rm -rf "$FINAL_DIR"
mv "$TMP_DIR/unpacked" "$FINAL_DIR"
printf '%s\n' "$FINAL_DIR/bin/node"
