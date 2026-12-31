# Running and testing the website locally

No installation is needed. Choose one way:

1. **Double-click `ota.html`** (or `dashboard.html`) and open it in Chrome or Edge.
2. **Local server** (recommended when sharing the folder):
   - Windows: double-click `run_local.bat`
   - macOS / Linux: `./run_local.sh`
   then open `http://localhost:8080/dashboard.html`.
3. Host the folder on any `https` static site (for example GitHub Pages).

## Quick check (about two minutes, no board needed)

1. Open the **Dashboard**: three link cards (Wired, Wireless, Bluetooth) and the memory maps.
2. Open **Connectivity**: the three tabs switch; each has its own send-message box.
3. Open **Firmware update**: the **Wired / Bluetooth** tabs switch the connection row.
4. Choose a `.bin`: the MASTER or SLAVE badge lights up with the version.
5. Open **Transfer history**: the table, filters and Export work with no records.

## With a board

- **Wired**: Connect → choose the USB adapter → **Read device**.
- **Bluetooth**: Connect → choose the module → **Read device**.
- If nothing answers, the page explains what it received (nothing, noise, or other firmware).
  Press **Copy** on the console and send the text for support.

## If the browser blocks Wired or Bluetooth

A yellow banner appears. Use desktop Chrome or Edge (version 89 or newer) and open the page from
the local file, `localhost` or `https`.
