# Oraforge POS — Windows desktop builds

The Windows desktop app runs the existing POS web UI in Edge/Chrome, served by a local Node.js process. The operational database is a local SQLite file accessed through Node's built-in `node:sqlite` module — not browser IndexedDB and not a remote PostgreSQL/Supabase service.

## Downloads

The GitHub Actions workflow builds the portable Windows ZIP and installer. The portable package contains `OraforgePOS.exe`, a verified bundled Node.js runtime, app assets, the SQLite store module, `pos.sqlite3` seed file when present, `Stop POS.cmd`, and checksums.

The packaged launcher opens the POS at `http://localhost:3000/pos`. Customers do not need to install Node.js separately.

## Local data

The live SQLite database, browser profile, backups and merchant provider settings live under:

```text
%LOCALAPPDATA%\OraforgePOS\
  pos.sqlite3
  browser-edge\ or browser-chrome\
  backups\
  swifta.txt
  sozuri-config.json
```

The database stays outside the application folder so updates do not replace sales data. Do not delete this directory during an update or uninstall unless the merchant has exported and retained a backup.

On first desktop launch, a clean SQLite record store imports existing POS records from the selected browser profile's IndexedDB/localStorage. The import is atomic and runs only when SQLite is empty. Keep the original browser profile and data folder until the migrated data has been verified.

## Build pipeline

The CI pipeline installs the locked Capacitor dependencies, runs JavaScript tests, bundles the browser bridge with blank native provider credentials, downloads and verifies the official Windows Node runtime, compiles the Go launcher, packages the SQLite store, runs desktop server/database smoke tests, and builds the installer.

To build locally on Linux with Python 3, curl, Go, and Node.js/npm:

```bash
npm ci --prefix capacitor
python3 windows/build.py
python3 windows/verify_package.py
POS_TEST_SERVER=dist/windows/OraforgePOS/app/capacitor/dev-server.js node --test windows/server-smoke.cjs
```

The packaged build includes the Node runtime; source-mode development uses the Node.js installation on the developer's PC and requires Node.js 22.13 or later.

## Provider settings

M-Pesa/Swifta and SMS/Sozuri credentials are stored per device under `%LOCALAPPDATA%\OraforgePOS`. They are not bundled into the installer. Payment and SMS provider calls need internet connectivity.

The local Windows eTIMS companion remains part of the Windows package. Do not assume the Linux source launcher provides the Windows signing helper.

## Acceptance testing

Before distributing a release, test shop registration, cash sale, stock adjustment, sales history, receipt printing, backup/restore, restart with existing data, in-place update, M-Pesa with a merchant-provided key, SMS and eTIMS with the Windows helper. CI checks the server and SQLite persistence; it cannot prove external hardware or provider integrations work.
