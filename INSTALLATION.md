# Run the local browser POS

This branch runs a local web server and opens the POS portal in a normal browser tab. It does not install or package a desktop application. The database is local SQLite; this branch does not use Supabase, PostgreSQL, a hosted database URL, or the Vercel database API.

## Requirements

- Windows 10/11 or a modern Linux desktop.
- No separate Node.js installation is required. The launcher uses a compatible system runtime or downloads a verified portable Node.js 24.24.0 runtime on first launch.
- Microsoft Edge or Chrome on Windows; a default desktop browser on Linux.
- Internet only for services such as M-Pesa/Swifta, SMS, image lookup and KRA eTIMS.

## Windows

1. Make sure Microsoft Edge or Google Chrome is installed.
2. Extract or clone the complete repository folder.
3. Double-click `start-pos.bat`.

When a compatible Node.js runtime is not already installed, the BAT downloads and verifies the portable Node.js 24.24.0 runtime automatically. That first download needs internet access; later launches can work offline.

The launcher starts `capacitor/dev-server.js` in local SQLite mode and opens `http://localhost:3000/pos` in a regular Edge/Chrome browser tab. It does not use Chrome/Edge app mode and does not run an installer. Double-click `stop-pos.bat` to stop the server cleanly.

The database is stored at `%LOCALAPPDATA%\\OraforgePOS\\pos.sqlite3`.

## Linux

1. Make sure a browser is installed.
2. From the repository root, run:

The launcher uses a compatible Node.js runtime already on the computer or downloads and verifies Node.js 24.24.0 on first launch. The first-time download needs internet access when no compatible runtime is present.

```bash
chmod +x ./start-pos.sh ./stop-pos.sh
./start-pos.sh
```

Run `./stop-pos.sh` to stop the server. The launcher opens `http://localhost:3000/pos`. The database is stored under `$XDG_DATA_HOME/OraforgePOS/pos.sqlite3`, or `~/.local/share/OraforgePOS/pos.sqlite3` when `XDG_DATA_HOME` is unset.

## Existing local data migration

On first local-browser launch, the app checks the browser profile's former POS IndexedDB and localStorage fallback. If the SQLite record table is empty, the bridge copies the existing records into SQLite in a single guarded import. It does not overwrite an SQLite database that already contains records.

Keep the existing browser profile and the OraforgePOS data folder until you have confirmed the migrated sales, products and settings. Use **Settings → Backup & restore** before moving devices.

## Storage and operation

- Operational POS data is stored in `pos.sqlite3`; it is not stored in browser IndexedDB in local SQLite mode.
- SQLite is opened by the local Node server and is accessed by the browser through same-origin loopback endpoints.
- Database writes use SQLite transactions; the fiscal ledger uses revision-based compare-and-set so concurrent browser tabs cannot silently overwrite each other's updates.
- Daily backups and provider configuration are stored beside the SQLite file in the OraforgePOS data directory.
- Do not place the active database on a network-mounted folder or open it from multiple computers.

## eTIMS and payment notes

The Windows eTIMS companion remains a separate local Windows service. The Linux POS/database works independently, but official eTIMS signing through that companion is not provided by the Linux launcher.

M-Pesa, SMS and other provider calls still require internet connectivity and merchant-specific configuration. Provider credentials are not bundled in the application.
