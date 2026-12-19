# Eity Fity POS

An offline-first point-of-sale application for retail, hardware, pharmacy, restaurant, bar, boutique and garage businesses.

The desktop branch stores operational data in a local **SQLite database**. It does not require Supabase, PostgreSQL, a hosted database, or an internet connection for ordinary POS work.

## Run the desktop POS

Both launchers start the local Node server and open the POS in your browser.

### Windows

1. Install Node.js 22.13 or newer and Microsoft Edge or Google Chrome.
2. Double-click `start-pos.bat` (or `Start Oraforge POS.cmd`).

The Windows launcher starts the server in the background and opens a dedicated Edge/Chrome app window.

### Linux

Requirements: Node.js 22.13 or newer, a desktop browser, and `xdg-open`.

```bash
chmod +x ./start-pos.sh
./start-pos.sh
```

The launcher starts the local server and opens `http://localhost:3000/pos` in the default browser.

## Local database and backups

The app uses Node's built-in `node:sqlite` module. It stores shop data, products, stock, customers, receipts, sales and settings in one SQLite file:

- **Windows:** `%LOCALAPPDATA%\OraforgePOS\pos.sqlite3`
- **Linux:** `$XDG_DATA_HOME/OraforgePOS/pos.sqlite3`, or `~/.local/share/OraforgePOS/pos.sqlite3` when `XDG_DATA_HOME` is not set.

The database is created automatically. SQLite uses WAL journaling and full synchronous writes. It is kept outside the source/install folder so application updates do not replace the merchant's live database.

When an existing browser profile has POS data in IndexedDB or the old localStorage fallback, the desktop bridge imports it into SQLite **once, only if the SQLite record store is empty**. The import is atomic and does not overwrite an existing database.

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

This preview uses the browser storage fallback. Use `start-pos.sh` or the Windows launcher to test the **desktop SQLite** path.

Windows installer/portable builds are assembled by `windows/build.py` and the GitHub Actions workflow. The packaged Windows runtime includes Node.js and does not require a customer to install Node.js.

## Data safety

- Do not delete the OraforgePOS data directory when updating the app.
- Do not run two copies of the same database from a network share.
- Close the POS cleanly before copying the SQLite database manually.
- Prefer the built-in Backup & restore workflow for moving a shop to another computer.
- Local POS records are not synced to a cloud database in this branch.
