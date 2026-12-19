# Eity Fity POS

An offline-first point-of-sale application for retail, hardware, pharmacy, restaurant, bar, boutique and garage businesses.

This branch runs the POS as a **local web server** and stores operational data in a local **SQLite database**. You use the POS through a normal browser tab. It does not require Supabase, PostgreSQL, a hosted database, or an internet connection for ordinary POS work.

## Start the local POS portal

### Windows

1. Make sure Microsoft Edge or Google Chrome is installed.
2. Extract or clone the complete repository folder.
3. Double-click `start-pos.bat`.

You do **not** need to install Node.js manually. The launcher uses a compatible Node.js runtime already on the computer or downloads and verifies a portable Node.js 24.24.0 runtime into the OraforgePOS data folder on first launch. An internet connection is needed for that first download when no compatible runtime is already available; after that, the POS server can start offline.

The BAT starts the local server and opens the POS portal in a regular Edge/Chrome browser tab at `http://localhost:3000/pos`. It does not open an app-mode window or install a desktop application. Double-click `stop-pos.bat` when you are finished to stop the local server.

### Linux

Requirements: a modern Linux desktop, a browser, and the standard `curl`, `tar`, and `sha256sum` utilities for the first-time runtime download (unless a compatible Node.js is already installed).

```bash
chmod +x ./start-pos.sh ./stop-pos.sh
./start-pos.sh
```

The launcher starts the local server and opens `http://localhost:3000/pos` in your default browser. Run `./stop-pos.sh` to stop it cleanly.

## Local database and backups

The app uses Node's built-in `node:sqlite` module. It stores shop data, products, stock, customers, receipts, sales and settings in one SQLite file:

- **Windows:** `%LOCALAPPDATA%\\OraforgePOS\\pos.sqlite3`
- **Linux:** `$XDG_DATA_HOME/OraforgePOS/pos.sqlite3`, or `~/.local/share/OraforgePOS/pos.sqlite3` when `XDG_DATA_HOME` is not set.

The database is created automatically. SQLite uses WAL journaling and full synchronous writes. It is kept outside the source folder so updating the application does not replace the merchant's live database.

When an existing browser profile has POS data in IndexedDB or the old localStorage fallback, the browser bridge imports it into SQLite **once, only if the SQLite record store is empty**. The import is atomic and does not overwrite an existing database.

Automatic daily backups are stored in the same OraforgePOS data directory. You can also use **Settings → Backup & restore** to export or restore a portable JSON backup. Keep a copy away from the POS computer.

## Internet-dependent services

Core POS functions use the local SQLite database and continue to work offline. The following integrations still need connectivity and the relevant merchant credentials: M-Pesa/Swifta, SMS/Sozuri, product image lookup and KRA eTIMS services.

The local KRA eTIMS helper is currently Windows-specific. The Linux launcher runs the POS and local SQLite database; it does not provide the Windows eTIMS signing companion.

## Development

The browser preview workflow remains available:

```bash
npm ci --prefix capacitor
npm run build:bridge --prefix capacitor
./start-apk-browser.sh
```

This preview uses the browser storage fallback. Use `start-pos.bat` or `start-pos.sh` to run the local SQLite-backed POS portal.

## Data safety

- Do not delete the OraforgePOS data directory when updating the app.
- Do not run two copies of the same database from a network share.
- Close the POS server cleanly before copying the SQLite database manually.
- Prefer the built-in Backup & restore workflow for moving a shop to another computer.
- Local POS records are not synced to a cloud database in this branch.
