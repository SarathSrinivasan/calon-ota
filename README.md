<<<<<<< HEAD
# TESTING BOOTLOADER — final responsive OTA workspaces

- Firmware OTA is the only OTA entry in the sidebar. It opens the MQTT or USART choice.
- MQTT OTA and USART OTA are separate pages. Each has BIN selection, update controls and a dedicated right-side live console.
- All MQTT broker/topic settings remain on Connectivity.
- All USART peripheral, baud-rate and USB-UART adapter configuration is on Connectivity → USART connectivity and serial profile. USART OTA no longer repeats those settings; it uses the saved profile and offers only Connect configured adapter / Disconnect.
- Configure and authorize the USB-UART adapter in Connectivity once. The browser permission remains available to the same origin; the USART OTA page reopens the saved permitted adapter using its USB VID/PID.
- The browser's native serial permission dialog is a browser security surface and cannot be drawn inside the webpage.
- MQTT and USART share a one-connection-at-a-time lock.
- Desktop OTA workspaces fit the viewport with internal console/controls sizing. Smaller screens switch to a responsive stacked layout and may scroll vertically where the available screen height requires it.
- Web Serial requires Chrome/Edge on localhost or HTTPS; do not open from file://.
- MQTT browser connection uses WebSocket/WSS; the EC200U uses MQTT/TCP to the same broker and matching topics.
- OTA protocol is unchanged: MQTT BEGIN/DATA/END with BEGIN_OK/ACK/OTA_SUCCESS; serial UPD1 header and 256-byte blocks.
- Firmware image validation still uses the existing configured application address/range. Verify it against the actual MCU linker script before programming.
- Syntax/layout checks do not constitute physical hardware validation.

## Final audit and device-management additions

- **MQTT OTA** and **USART OTA** remain separate workspaces, with a direct switch link at the top of each page.
- MQTT OTA keeps its live device console. `OTA_READY` is displayed from the configured status topic and is required before the update button is enabled.
- Device profiles support add, edit, delete, activate, import and export. Each profile stores its own device ID, broker WebSocket endpoint, command/status topics and optional credentials in browser local storage.
- Successful and failed MQTT/USART OTA attempts are recorded locally with completion timestamp, transport, device ID, BIN filename, byte count, CRC32, elapsed duration, result and confirmation/error evidence.
- Transfer history exports as `.xlsx` when the SheetJS library can be loaded; otherwise it exports Excel-compatible `.csv`.
- MQTT `OTA_SUCCESS` is recorded as staging validation, not proof that the application has booted. USART `IMAGE_VALID` is recorded as bootloader validation. Device-side install/boot confirmation requires a firmware status message and is not inferred by this web app.

## Browser requirements

Use Chrome or Edge. Web Serial requires `localhost` or HTTPS (not a direct `file://` page in browsers that restrict Web Serial). MQTT.js and Excel export use CDN libraries, so internet access is required for those libraries. All device profiles and transfer history are local to the browser unless separately exported.


## Latest UI and serial reliability updates
- Connectivity includes a timestamped live console for MQTT connection events, device status payloads, and USART serial output. Use Clear console or Export log for bench records.
- The sidebar logo now uses a vector mark and scales with the responsive layout.
- Dashboard cards and engineering panels use responsive columns to reduce unnecessary page scrolling and prevent horizontal overflow when browser zoom changes.
- USART receive buffering is bounded, text acknowledgements are searched across the full retained buffer, and a failed serial open attempts to release reader/writer locks and close the port. A pre-existing `BL_READY` message is retained rather than discarded before OTA starts.
- The selected STM32 USART label still represents physical wiring only; the browser COM-port chooser selects the USB-UART adapter and cannot reroute MCU pins.

The serial reliability changes are browser-side safeguards. They do not replace verifying TX/RX cross-wiring, common ground, 3.3 V logic, correct baud rate, MCU UART pin alternate-function setup, bootloader receive timing, and the firmware's UPD1/ACK protocol on the actual board.


Latest update: MQTT keeps neutral raw-BIN diagnostics. The USART master profile validates the STM32G0B1 SRAM range, 234 KiB limit, reset vector, application origin `0x0800A000`, and CRC32 before transfer; the target bootloader validates the image again.


## G0B0 master and F103 slave USART update routing

The USART OTA page now has a destination selector:

- **STM32G0B1 master firmware:** PC USB-to-TTL adapter connects to USART1 (PA9/PA10) or USART2 (PA2/PA3). The direct UPD1 bootloader flow is supported on both ports.
- **F103 slave firmware:** PC connects to either G0B1 PC USART. The G0B1 relay forwards the image through LPUART2 (PB6/PB7) or USART3 (PD8/PD9) RS485 to the F103 bootloader.

For F103 relay mode, the browser sends `SLAVE_OTA_START\r\n`, waits for `SLAVE_OTA_READY\r\n`, sends `UPD1 + uint32_le(length) + uint32_le(CRC32) + image`, then waits for `SLAVE_OTA_SUCCESS` or `SLAVE_OTA_ERROR:<reason>`. It does not send the G0B0 `BOOT_MODE_ACTIVATE` command in slave mode and does not handle F103 block ACKs directly. Those are handled by the G0B0 relay firmware.

The relay staging buffer in the matching G0B0 firmware is 48 KiB, so the browser rejects F103 slave images larger than 49,152 bytes. The G0B0/F103 source firmware is not included or modified in this frontend ZIP. It must implement the relay protocol described in `F103_SLAVE_OTA_SETUP.txt`; otherwise slave mode will time out. The frontend was syntax/ZIP checked but not tested on physical hardware.


## Package integration note

The combined package defaults to **STM32G0B1 master application update**. Select USART1 or USART2 according to the USB-to-TTL wiring. The browser sends `BOOT_MODE_ACTIVATE\r\n`, waits for `BL_READY`, and then sends the UPD1 image protocol.

F103 relay mode remains available. Its valid RS485 routes are G0B1 LPUART2 or USART3; these are separate from the selected PC-side USART1/USART2 connection.
=======
# calon-ota
>>>>>>> d7b15e1354436e76ccbbde882cfc75cf1c33f4c7
