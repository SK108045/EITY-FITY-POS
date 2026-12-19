# Oraforge POS — Windows local browser launch

The SQLite branch runs Oraforge POS as a local web server and opens the portal in a regular Edge or Chrome browser tab. It does not require an EXE launcher, installer, or desktop-app window.

## Start the POS

1. Make sure Microsoft Edge or Google Chrome is installed.
2. Extract or clone the complete repository folder.
3. Double-click `start-pos.bat`.

The portal opens at `http://localhost:3000/pos`. The local Node server uses the built-in `node:sqlite` module and runs only on the local computer.

You do not need to install Node.js manually. The launcher uses a compatible Node.js runtime already on the machine, or downloads and checksum-verifies the portable Node.js 24.24.0 ZIP into the OraforgePOS data folder on first launch. That first download needs internet access if a compatible runtime is not already installed. Subsequent launches can run offline.

To stop the server, double-click `stop-pos.bat`.

## Local data

The live SQLite database, browser profile, backups, logs and portable runtime live under:

```text
%LOCALAPPDATA%\OraforgePOS\
  pos.sqlite3
  browser-edge\ or browser-chrome\
  backups\
  logs\
  runtime\
```

The database stays outside the source folder so updates do not replace sales data. Do not delete this directory when updating the POS.

The launcher reuses its selected Edge/Chrome browser profile and opens a normal tab rather than browser app mode. On first local launch, a clean SQLite record store imports existing POS records from that browser profile's IndexedDB/localStorage. The import is atomic and runs only when SQLite is empty. Keep the profile and data folder until the migrated data has been verified.

## Requirements and integrations

- Windows 10/11.
- Microsoft Edge or Google Chrome.
- Internet for the first portable Node download when no compatible Node.js 24.24.0+ runtime exists, and for online integrations such as M-Pesa/Swifta, SMS/Sozuri, product image lookup and KRA eTIMS.
- KRA eTIMS invoicing connects to the local **PawaTax Local** Windows SDK background service (`127.0.0.1:17500`). Configure your PawaTax branch API key under **Settings → PawaTax Local SDK**; the POS browser portal can start without it, and KRA transmission is handled directly in PawaTax Desktop.

CI on this branch validates the local server, SQLite persistence and the Windows BAT launcher. It does not build or publish a Windows installer or desktop executable.
