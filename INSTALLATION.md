# Installation — Local SQLite Desktop POS

This branch is a local desktop deployment. It does not use Supabase, PostgreSQL, a hosted database URL, or the Vercel database API.

## Requirements

- Windows 10/11 or a modern Linux desktop.
- Node.js 22.13 or later. The desktop server requires the built-in `node:sqlite` module.
- Microsoft Edge or Chrome on Windows; any default desktop browser on Linux.
- Internet only for services such as M-Pesa/Swifta, SMS, image lookup and KRA eTIMS.

## Windows source run

1. Install Node.js 22.13+ and Microsoft Edge or Chrome.
2. Extract/clone the complete repository.
3. Double-click `start-pos.bat`.

The launcher starts `capacitor/dev-server.js` in desktop mode and opens the POS at `http://localhost:3000/pos`. Its database is `%LOCALAPPDATA%\OraforgePOS\pos.sqlite3`.

The Windows portable ZIP/installer includes a bundled Node.js runtime. Customers using that package do not need to install Node.js separately.

## Linux source run

1. Install Node.js 22.13+ and a browser.
2. From the repository root, run:

```bash
chmod +x ./start-pos.sh
./start-pos.sh
```

The launcher opens `http://localhost:3000/pos`. The database is stored under `$XDG_DATA_HOME/OraforgePOS/pos.sqlite3`, or `~/.local/share/OraforgePOS/pos.sqlite3` when `XDG_DATA_HOME` is unset.

## Existing local data migration

On first desktop launch, the app checks the browser profile's former POS IndexedDB and localStorage fallback. If the SQLite record table is empty, the bridge copies the existing records into SQLite in a single guarded import. It does not overwrite an SQLite database that already contains records.

Keep the browser profile and the OraforgePOS data folder until you have confirmed the migrated sales, products and settings. Use **Settings → Backup & restore** before moving devices.

## Storage and operation

- Operational POS data is stored in `pos.sqlite3`; it is not stored in the browser's IndexedDB in desktop mode.
- SQLite is opened by the local Node server and is accessed by the browser through same-origin loopback endpoints.
- Database writes use SQLite transactions; the fiscal ledger uses revision-based compare-and-set so concurrent browser tabs cannot silently overwrite each other's updates.
- Daily backups and provider configuration are stored beside the SQLite file in the OraforgePOS data directory.
- Do not place the active database on a network-mounted folder or open it from multiple computers.

## eTIMS and payment notes

The Windows eTIMS companion remains a separate local Windows service. The Linux POS/database works independently, but official eTIMS signing through that companion is not provided by the Linux launcher.

M-Pesa, SMS and other provider calls still require internet connectivity and merchant-specific configuration. Provider credentials are not bundled in the application.
