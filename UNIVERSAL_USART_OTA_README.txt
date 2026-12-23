TESTING BOOTLOADER - UNIVERSAL USART OTA WEB PAGE

WHAT IS INCLUDED
- Existing website UI, CSS, pages and MQTT files are preserved.
- USART OTA page now has an MCU/bootloader series selector.
- UART image validation uses the selected target's flash and SRAM map.
- UART protocol remains UPD1 + 8-byte little-endian length/CRC32 header,
  256-byte data blocks, ACK/NAK, and IMAGE_VALID.
- USART link test listens for BL_READY / application startup messages.
- F103 profile allows USART1 only.
- G0B0 profiles allow USART1 or USART2 (choose the wired interface in Connectivity).
- Optional left-sidebar HTTP(S) logo URL is configurable in assets/js/brand-logo.js.

SUPPORTED PROFILES FROM THE UPLOADED SOURCE
1) STM32F103C8T6
   App: 0x08004000..0x0800FFFF, max 48 KiB, SRAM 20 KiB.
   USART1 PA9/PA10, 115200 8-N-1.
   Supplied application handles BOOT_MODE_ACTIVATE.

2) STM32G0B0RET6 UART bootloader (standalone UART application)
   Bootloader config expects app: 0x0800A000..0x080447FF, max 234 KiB.
   USART1 PA9/PA10 or USART2 PA2/PA3, 115200 8-N-1.
   IMPORTANT SOURCE ISSUE: the supplied standalone UART application linker script
   starts at 0x08004000, while the bootloader expects 0x0800A000. The BIN from
   that unmodified application will fail the profile's vector-address check.
   Its application main.c also does not implement BOOT_MODE_ACTIVATE, so start
   the OTA page and reset the MCU while it waits for BL_READY. Rebuild the app
   linker script at 0x0800A000 before using this profile.

3) STM32G0B0RET6 MQTT + UART bootloader
   App: 0x0800A000..0x080447FF, max 234 KiB.
   USART1 PA9/PA10 or USART2 PA2/PA3, 115200 8-N-1.
   Supplied application implements BOOT_MODE_ACTIVATE on USART1 and USART2.

IMPORTANT
- The browser's USB COM chooser selects the USB-UART adapter, not the MCU USART.
  The selected USART in Connectivity must match your actual board wiring.
- Cross TX/RX, connect GND, use 3.3 V TTL (not RS232 voltage levels).
- Web Serial requires Chrome/Edge on HTTPS or localhost.
- For F103 choose USART1. For G0B0 choose USART1 or USART2 according to wiring.
- The website does not make mismatched firmware images compatible; linker scripts
  and bootloader partition addresses must agree.
- No physical hardware was available here; run the link test and verify on board.

LOGO URL
Open assets/js/brand-logo.js and set:
window.TB_BRAND_LOGO_URL = "https://your-domain.com/logo.png";
Leave it empty to retain the built-in SVG logo. The URL must be publicly reachable.

RUN
Use run_local.bat on Windows, or run_local.sh on Linux/macOS, then open the local
site in Chrome/Edge. Alternatively host the folder on HTTPS.

UNIVERSAL UART BIN HANDLING (UPDATED)
------------------------------------
The USART updater does not assume an MCU family, flash start address, SRAM size,
or fixed maximum BIN size. Raw .BIN files do not carry a dependable target
memory map. The browser calculates file length and CRC32 and displays the first
two vector words as diagnostics only. The connected target bootloader is
responsible for validating its own flash bounds, vector table, and image.

The UART transport sends UPD1 + 32-bit little-endian image length + CRC32,
then 256-byte data blocks with one ACK/NAK per block, and waits for IMAGE_VALID.
This matches the three UART bootloader implementations inspected in the source
package. Select the actual MCU USART pins wired to the USB-UART adapter; the
browser cannot route MCU pins or change the MCU's USART peripheral.

BOOT ENTRY: The page first listens for BL_READY. If it is not seen, it sends
BOOT_MODE_ACTIVATE and waits for BL_READY. Firmware that does not implement
that software-entry command still requires the board's normal boot-entry method
(e.g. reset during the waiting period). A USB adapter being connected does not
by itself prove that the MCU bootloader is running.

IMPORTANT RAW BIN LIMITATION:
A raw .BIN has no standard embedded MCU identity or load address. Therefore the
webpage intentionally does not claim to identify the MCU or prove that a BIN
matches the connected board. The bootloader must enforce its own flash limits
and reject incompatible images. For automatic target identification before
transfer, use ELF/Intel HEX or a signed manifest containing target ID, flash
address, image length, and CRC/hash.


LATEST DEVELOPMENT FIX (MQTT + USART)
-------------------------------------
Both MQTT and USART pages now use the same neutral raw-BIN pre-check:
- Requires only the minimum 8 bytes needed to read the Cortex-M vector words.
- Calculates file length and CRC32.
- Shows initial SP/reset-vector values as diagnostics.
- Does NOT compare the BIN against a fixed STM32F103 or STM32G0B0 SRAM,
  flash start, end address or maximum application size.
- MQTT topics, BEGIN/DATA/END messages, ACK offsets, retry handling and
  OTA_SUCCESS confirmation are retained unchanged.
- USART UPD1 header, 256-byte transfer blocks, ACK/NAK and IMAGE_VALID are
  retained unchanged.
The target-side bootloader/application must validate the image against its
actual partition before erasing/programming. A raw BIN cannot prove its own
MCU identity or load address. Never flash a BIN to an unknown target unless
the target bootloader enforces safe address and size checks.


F103 SLAVE UPDATE THROUGH G0B0 MASTER (CURRENT WEBSITE ROUTE)
------------------------------------------------------------
The USART OTA page now has two destination modes:

1) G0B0 master firmware
   PC USB-to-TTL adapter -> G0B0 USART2 (PA2/PA3).
   The website uses the existing direct UPD1 bootloader flow for the G0B0.

2) F103 slave firmware
   PC USB-to-TTL adapter -> G0B0 USART2 (PA2/PA3).
   G0B0 USART1 (PA9/PA10) -> RS485 -> F103 USART1 (PA9/PA10).
   G0B0 RS485 DE/RE: PB5. F103 RS485 DE/RE: PA8.
   The browser does not connect directly to the F103.

F103 RELAY PROTOCOL EXPECTED BY THE WEBSITE
-------------------------------------------
- Browser sends ASCII: SLAVE_OTA_START followed by CR LF.
- G0B0 application replies: SLAVE_OTA_READY followed by CR LF.
- Browser sends 12-byte frame header:
    bytes 0..3  = ASCII "UPD1"
    bytes 4..7  = image length, uint32 little-endian
    bytes 8..11 = CRC32, uint32 little-endian
- Browser streams the raw image bytes in 256-byte writes. These writes are
  transport chunks only; the browser does not expect per-block ACKs from F103.
- G0B0 relay firmware validates/stages the image, activates F103 bootloader
  over its USART1 RS485 interface, forwards UPD1 and the image to F103, and
  handles the F103 ACK/NAK responses itself.
- G0B0 finally sends ASCII SLAVE_OTA_SUCCESS or SLAVE_OTA_ERROR:<reason> to PC.
- Browser waits for this final G0B0 result (up to 180 seconds).

IMPORTANT FIRMWARE REQUIREMENT
------------------------------
This ZIP changes the website/frontend only. It does not contain or modify the
G0B0/F103 firmware source projects. The G0B0 application must implement the
SLAVE_OTA_START / SLAVE_OTA_READY relay protocol and final result messages.
The F103 bootloader/application must use USART1 for the RS485 update link.
The current relay staging design has a 48 KiB image buffer; the website rejects
F103 slave BIN files larger than 49,152 bytes. Do not use slave relay mode with
firmware that only implements the generic direct UPD1 USART bootloader protocol.

No physical reset is requested by the website during normal slave OTA. The
G0B0 relay firmware is responsible for issuing BOOT_MODE_ACTIVATE to the F103
over RS485 and the F103 application/bootloader must perform software reset
entry. No hardware reset-button step is part of this browser protocol.

WIRING REMINDER
---------------
PC USB-TTL TX -> G0B0 PA3 (USART2 RX)
PC USB-TTL RX <- G0B0 PA2 (USART2 TX)
PC USB-TTL GND <-> G0B0 GND
Use 3.3 V TTL, not RS232 voltage levels.

G0B0 USART1 RS485 <-> F103 USART1 RS485. Ensure A/B polarity, common reference
ground as required by the transceivers, termination/biasing, and DE/RE timing
are correct. Confirm baud rate matches both firmware builds.


DUAL G0B0 RS485 ROUTING UPDATE
------------------------------
The F103 slave OTA route now allows the operator to select one of two G0B0
RS485 interfaces while keeping the PC USB-to-TTL connection on G0B0 USART2:

- G0B0 USART1: PA9 TX, PA10 RX, DE/RE PB5.
- G0B0 USART3: PD8 TX, PD9 RX, DE/RE PB2.
- F103 slave side remains USART1: PA9 TX, PA10 RX, DE/RE PA8.

The website sends SLAVE_OTA_START_USART1 or SLAVE_OTA_START_USART3. The G0B0
application selects the corresponding UART for the complete relay transaction
(BOOT_MODE_ACTIVATE, UPD1 header, data blocks, ACKs, IMAGE_VALID and app-start
confirmation). The RS485 driver changes the correct DE/RE pin for each UART.
The old SLAVE_OTA_START command remains accepted as USART1 for compatibility.

Do not connect the F103 to both G0B0 transceivers simultaneously unless the
board wiring is intentionally designed for that topology. Select the route
that is physically wired. This is manual route selection, not automatic
physical-link discovery.
