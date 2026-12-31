# TESTING BOOTLOADER — firmware update website

A static website (no server, no install) to update the **master** and up to
**sixteen slave** boards of the CALON swapping station, over three links:

| Link | What it uses | Page |
|---|---|---|
| **Wired** | USB-serial adapter on the master's PC port | Firmware update → Wired |
| **Bluetooth** | Bluetooth serial module on the master's second PC port | Firmware update → Bluetooth |
| **Wireless** | The board's cellular modem through a secure broker | Wireless firmware update |

Wired and Bluetooth follow exactly the same steps and use the same bootloader.

## Pages

- **Dashboard**: the three links, the last transfer, the workflow and the flash memory maps.
- **Connectivity**: choose and save Wired, Wireless or Bluetooth; send test messages.
- **Firmware update**: connect, read the devices, choose a `.bin`, flash.
- **Wireless firmware update**: the same update over the wireless link.
- **Devices & profiles**: saved target devices.
- **Transfer history**: every attempt with versions, CRC and the result of each slave; export to Excel/CSV.

## Requirements

- Desktop **Google Chrome** or **Microsoft Edge** (version 89 or newer) for Wired and Bluetooth.
  Firefox, Safari and phone browsers cannot use a cable or Bluetooth; the Wireless page works anywhere.
- Open `ota.html` (or any page) by double-click, from `http://localhost`, or from an `https` site.
  Plain `http` from another PC is blocked by the browser.
- Everything the pages need is inside this folder (`assets/`), no internet is required.

## Wired

1. USB-serial adapter: adapter TX → master RX, adapter RX ← master TX, GND, 3.3 V levels.
   Master PC port A is PA9/PA10, port B is PA2/PA3. Baud rate 115200.
2. **Connectivity → Wired → Add port → Save**, or press **Connect** on the Firmware page.

## Bluetooth

1. Fit a Bluetooth serial module (HM-10, JDY-23, HC-08, nRF serial or similar) on the master's
   port B (PA2/PA3), set to **115200 baud**.
2. **Firmware update → Bluetooth → Connect**: the browser lists nearby devices; choose the module.
   A module accepts one connection, so disconnect phones and other PCs first.
3. If a flash stops with a timeout, choose **Transfer speed → Safe**.

## Flashing

1. **Read device**: the master and all slaves restart by software, then the page lists the
   installed versions and every slave with its DIP code.
2. Choose the `.bin`. The page detects master or slave and compares the version; an older or
   identical version asks for confirmation (**Proceed / Cancel**).
3. **Flash**. Every step is shown in plain words in the console (**Pause**, **Copy**, **Clear**).

The bootloaders themselves are flashed once with ST-Link; this website updates the applications.
Never write an application `.bin` with a programming tool by hand: a `.bin` has no address and
overwrites the bootloader. Use the `.hex` files for that.

## Settings

Saved in this browser only (nothing is sent anywhere): port, baud rate, Bluetooth device name and
speed, wireless broker settings, device profiles, transfer history, theme.

## Files

`*.html` pages · `assets/js` scripts · `assets/css/app.css` · `assets/img` logo ·
`assets/vendor` libraries (wireless link, Excel export).

## Heartbeat (heartbeat.html)
Live view of device heartbeats over MQTT. Pick a public broker (HiveMQ, EMQX) or your own, enter the topic (default telemetry/bms/raw, wildcards allowed), press Connect. Each topic is one row with online/offline, last seen, interval, count, size and the latest data (JSON fields, text, or HEX for binary). Settings are saved separately in this browser; the firmware-update pages are not affected.
