# Oraforge POS — Windows local browser launch

The SQLite branch runs Oraforge POS as a local web server and opens the portal in a regular Edge or Chrome browser tab. It does not require an EXE launcher, installer, or desktop-app window.

## Start the POS

1. Install Node.js 22.13 or newer.
2. Make sure Microsoft Edge or Google Chrome is installed.
3. Extract or clone the complete repository folder.
4. Double-click `start-pos.bat`.

The portal opens at `http://localhost:3000/pos`. The local Node server uses the built-in `node:sqlite` module and runs only on the local computer.

To stop the server, double-click `stop-pos.bat`.

## Local data

The live SQLite database, browser profile, backups and merchant provider settings live under:

```text
%LOCALAPPDATA%\OraforgePOS\
  pos.sqlite3
  browser-edge\ or browser-chrome\
  backups\
  logs\
```

The database stays outside the source folder so updates do not replace sales data. Do not delete this directory when updating the POS.

The launcher reuses its selected Edge/Chrome browser profile and opens a normal tab rather than browser app mode. On first local launch, a clean SQLite record store imports existing POS records from that browser profile's IndexedDB/localStorage. The import is atomic and runs only when SQLite is empty. Keep the profile and data folder until the migrated data has been verified.

## Requirements and integrations

- Node.js 22.13 or later with `node:sqlite`.
- Microsoft Edge or Google Chrome.
- Internet access only for integrations such as M-Pesa/Swifta, SMS/Sozuri, product image lookup and KRA eTIMS.
- The local Windows eTIMS companion remains a separate service; the POS browser portal can start without it.

CI on this branch validates the local server, SQLite persistence and the Windows BAT launcher. It does not build or publish a Windows installer or desktop executable.
