/* Firmware OTA over the wired link: master + slave images, version control.
 *
 * Bootloader protocol (Master_boot uart_bootloader.c / slave_update.c):
 *   software entry : "BOOT_MODE_ACTIVATE\n" to the application -> BL_READY
 *   VER?           : "VER app=<hex|UNKNOWN|NONE> boot=<hex> check=.. crc=.."
 *   UPD2           : len,crc,version,flags (u32 LE) -> ACK, 256-byte chunks
 *                    with ACK, IMAGE_VALID, INSTALL_OK | INSTALL_FAILED:x
 *   SCAN + route   : SLAVE_SCAN addr=.. mode=.. crc=.. len=.. ver=.. / DONE
 *   SLV3           : len,crc,mask,flags (u32 LE) + route -> ACK, chunks,
 *                    SLAVE n START/VERSION/STAGED/ACTIVATE/OK/FAIL:x,
 *                    SLAVE_OTA_SUCCESS | SLAVE_OTA_ERROR:x
 *   GOAP           : leave the bootloader, start the master application
 */
(() => {
  const $ = id => document.getElementById(id);
  const MASTER = { start: 0x0800A000, end: 0x080447FF, max: 234 * 1024, sram: [0x20000000, 0x20024000] };
  const SLAVE  = { start: 0x08005800, end: 0x08012BFF, max: 53 * 1024,  sram: [0x20000000, 0x20005000] };
  const FW_INFO = 0x200, FW_MAGIC = 0x4E495746, T_MASTER = 0x4D, T_SLAVE = 0x53, ALLOW_DOWNGRADE = 1;
  const CHUNK = 256;
  const SLAVE_FAIL = {
    NO_RESPONSE: 'no answer (address, A/B wiring, power)', ENTER_BOOT_FAILED: 'did not restart into its bootloader',
    BEGIN_FAILED: 'could not erase bank 2', DATA_FAILED: 'a block was not acknowledged', END_FAILED: 'image rejected (CRC / vector)',
    VERIFY_FAILED: 'new firmware did not report the expected CRC', SLAVE_FLASH_DISABLED: 'updates switched off in this slave',
    VERSION_OLDER_NOT_CONFIRMED: 'older version, not confirmed', STAGED: 'waiting for activation'
  };

  let image = null;        // {bytes, crc, target:'master'|'slave', version, name}
  let busy = false, flashing = false;
  let slaves = {};         // addr -> {mode, ver, crc, len}
  let selected = new Set();

  // ---------- helpers ----------
  const hex8 = n => (n >>> 0).toString(16).toUpperCase().padStart(8, '0');
  const ver = v => (v ? `${(v >>> 24) & 255}.${(v >>> 16) & 255}.${(v >>> 8) & 255}.${v & 255}` : 'unknown');
  function crc32(b) { let c = 0xffffffff; for (const x of b) { c ^= x; for (let i = 0; i < 8; i++) c = (c & 1) ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return (c ^ 0xffffffff) >>> 0; }
  function log(t) { const el = $('console'); el.textContent += `\n[${new Date().toLocaleTimeString()}] ${t}`; el.scrollTop = el.scrollHeight; }

  // ---------- bootloader lines -> plain words ----------
  const dipOf = a => ((+a - 1) >>> 0).toString(2).padStart(4, '0');
  const S = n => `Slave ${n} (DIP ${dipOf(n)})`;
  const verTxt = h => (!h || h === 'UNKNOWN' || h === 'NONE') ? 'unknown' : ver(parseInt(h, 16));
  const maskList = h => { const m = parseInt(h, 16) >>> 0, r = []; for (let a = 1; a <= 16; a++) if (m & (1 << a)) r.push(a); return r.length ? r.join(', ') : 'none'; };
  const kv = s => Object.fromEntries((s.match(/\w+=\S+/g) || []).map(x => x.split('=')));
  const STEP_NAME = {
    PING: 'looking for the slave', ENTER_BOOT: 'asking it to restart', WAIT_BOOTLOADER: 'waiting for its bootloader',
    ERASE: 'erasing bank 2', DOWNLOAD: 'sending the firmware', VERIFY: 'checking the received image',
    INSTALL: 'copying into bank 1', START_NEW_APP: 'starting the new firmware', RUNNING_CRC: 'checking the running firmware',
    VERSION: 'version check', NONE: '—'
  };
  const NAK_NAME = {
    ERASE: 'flash erase failed', WRITE: 'flash write failed', CRC: 'CRC wrong', BAD_IMAGE: 'not a slave image',
    COPY: 'copy to bank 1 failed', DISABLED: 'updates switched off in this slave', VERSION: 'file older than installed',
    NOT_STAGED: 'no verified image waiting', BAD_OFFSET: 'block out of order', BAD_LENGTH: 'wrong size', BAD_STATE: 'unexpected command'
  };
  function explain(l) {
    let m;
    if (l === 'BL_READY' || l === 'BOOTLOADER HELLO') return 'Master bootloader is ready.';
    if (l.startsWith('BOOT_MODE_ACTIVATED')) return 'Master application accepted the request and restarts into its bootloader.';
    if (l.startsWith('IMAGE_VALID')) return 'Master firmware received and verified in the staging area.';
    if (l.startsWith('INSTALL_OK')) return '✔ Master firmware installed. The new application starts now.';
    if ((m = /^INSTALL_FAILED:?(\S*)/.exec(l))) return `✖ Master install failed (${m[1] || 'no reason'}). The old firmware is kept.`;
    if (l.startsWith('STARTING_APPLICATION')) return 'Master bootloader starts the application.';
    if (l.startsWith('NO_VALID_APPLICATION')) return 'Master bootloader: no valid application installed.';
    if ((m = /^SLAVE_ROUTE (\S+)/.exec(l))) return `RS485 port for the slaves: ${m[1]}.`;
    if (l.startsWith('SLAVE_MASK')) { const f = kv(l); return `Slaves selected for this update: ${maskList(f.selected)}${f.selected !== f.requested ? ` (asked: ${maskList(f.requested)}, enabled in the master: ${maskList(f.enabled)})` : ''}.`; }
    if (l.startsWith('SLAVE_IMAGE_VALID')) return 'Master received the slave firmware and checked its CRC.';
    if (l.startsWith('SLAVE_SCAN addr=')) { const f = kv(l); return `Found ${S(f.addr)} · ${f.mode === 'APP' ? 'application running' : 'in its bootloader'} · version ${verTxt(f.ver)}.`; }
    if (l.startsWith('SLAVE_SCAN_DONE')) { const f = kv(l); return `Scan finished. Slaves on the bus: ${maskList(f.present)}.`; }
    if (l.startsWith('SLAVE_BUS')) { const f = kv(l); return `Bus check: ${f.tx} frames sent, ${f.rx_frames} answers, ${f.rx_err} receive errors${+f.tx_err ? `, ${f.tx_err} send errors` : ''}.`; }
    if (l.startsWith('SLAVE_ACTIVATE_ALL')) return 'All selected slaves hold the verified new firmware. Switching them over one by one…';
    if ((m = /^SLAVE_OTA_RESULT ok=(\w+) fail=(\w+)/.exec(l))) return `Result · updated: ${maskList(m[1])} · failed: ${maskList(m[2])}.`;
    if (l.startsWith('SLAVE_OTA_SUCCESS')) return '✔ All selected slaves were updated.';
    if (l.startsWith('SLAVE_OTA_ERROR')) return `✖ Slave update finished with errors (${l.split(':')[1] || ''}).`;
    if ((m = /^SLAVE_PROGRESS addr=(\d+) pct=(\d+)/.exec(l))) return `${S(m[1])}: ${m[2]} % sent.`;
    if ((m = /^SLAVE (\d+) START/.exec(l))) return `──── ${S(m[1])} ────`;
    if ((m = /^SLAVE (\d+) VERSION current=(\S+) new=(\S+)/.exec(l))) return `${S(m[1])}: installed ${verTxt(m[2])} → file ${verTxt(m[3])}.`;
    if ((m = /^SLAVE (\d+) STEP (\w+)\s*(.*)$/.exec(l))) {
      const n = m[1], f = kv(m[3]);
      switch (m[2]) {
        case 'PING': return `${S(n)}: looking for it on the bus…`;
        case 'FOUND': return `${S(n)}: found, ${f.mode === 'APP' ? 'running its application' : 'already in its bootloader'}.`;
        case 'ENTER_BOOT': return `${S(n)}: restarting it into its bootloader (software reset)…`;
        case 'IN_BOOTLOADER': return `${S(n)}: bootloader ready after ${f.after || '?'}.`;
        case 'ERASE': return `${S(n)}: erasing bank 2 (download area). The running firmware in bank 1 is not touched.`;
        case 'DOWNLOAD': return f.offset ? `${S(n)}: transfer stopped at byte ${f.offset}.` : `${S(n)}: sending ${(+f.bytes).toLocaleString()} bytes…`;
        case 'VERIFY': return `${S(n)}: checking CRC, vector table and version of the received firmware…`;
        case 'INSTALL': return `${S(n)}: copying the new firmware from bank 2 into bank 1…`;
        case 'START_NEW_APP': return `${S(n)}: waiting for the new firmware to start…`;
        case 'RUNNING': return `${S(n)}: new firmware is running · version ${verTxt(f.ver)} · CRC 0x${f.crc}.`;
        default: return `${S(n)}: ${m[2].toLowerCase()} ${m[3]}`;
      }
    }
    if ((m = /^SLAVE (\d+) STAGED/.exec(l))) return `${S(m[1])}: new firmware verified and stored in bank 2. Old firmware keeps running until every selected slave is ready.`;
    if ((m = /^SLAVE (\d+) ACTIVATE/.exec(l))) return `${S(m[1])}: switching to the new firmware…`;
    if ((m = /^SLAVE (\d+) OK/.exec(l))) return `✔ ${S(m[1])} updated.`;
    if ((m = /^SLAVE (\d+) RETRY after (\w+)(?: step=(\w+))?/.exec(l))) return `${S(m[1])}: ${SLAVE_FAIL[m[2]] || m[2]} while ${STEP_NAME[m[3]] || m[3] || '…'}. Trying once more…`;
    if ((m = /^SLAVE (\d+) FAIL:(\w+)(?: step=(\w+))?(?: nak=(\w+))?/.exec(l))) {
      const nak = m[4] && m[4] !== 'NONE' ? ` · slave said: ${NAK_NAME[m[4]] || m[4]}` : '';
      return `✖ ${S(m[1])} failed: ${SLAVE_FAIL[m[2]] || m[2]} (while ${STEP_NAME[m[3]] || m[3] || '…'})${nak}.`;
    }
    if ((m = /^SLAVE (\d+) HINT bootloader_answers_at_address=(\d+)/.exec(l))) return `⚠ ${S(m[1])}: after the restart its bootloader answers at address ${m[2]} (DIP ${dipOf(m[2])}). This slave has an old or wrong slave bootloader. Flash SLAVE_MASTER on it with ST-Link.`;
    if ((m = /^SLAVE (\d+) HINT no_bootloader/.exec(l))) return `⚠ ${S(m[1])}: after the restart no bootloader answered. Check that SLAVE_MASTER (slave bootloader) is flashed on it.`;
    if (l.startsWith('SLAVE_RESET_START')) return 'Restarting every slave by software. Each one reads its DIP switch again when it starts.';
    if ((m = /^SLAVE (\d+) RESET_SENT mode=(\w+)/.exec(l))) return `${S(m[1])}: restarting (it was in its ${m[2] === 'APP' ? 'application' : 'bootloader'}).`;
    if ((m = /^SLAVE (\d+) RESET_REFUSED/.exec(l))) return `⚠ ${S(m[1])}: its bootloader is too old for the restart command. Update SLAVE_MASTER on it once.`;
    if ((m = /^SLAVE (\d+) RESET_NO_ANSWER/.exec(l))) return `⚠ ${S(m[1])}: no answer to the restart command (older application). Update it once, or power-cycle it.`;
    if ((m = /^SLAVE_RESET_WAIT ms=(\d+)/.exec(l))) return `Waiting ${(m[1] / 1000).toFixed(1)} s for the slaves to start again…`;
    if (l.startsWith('SLAVE_RESET_DONE')) { const f = kv(l); return `Slaves restarted: ${maskList(f.reset)}. Found before: ${maskList(f.found)}${parseInt(f.refused || '0', 16) || parseInt(f.silent || '0', 16) ? ` · not restarted: ${maskList(((parseInt(f.refused || '0', 16) | parseInt(f.silent || '0', 16)) >>> 0).toString(16))}` : ''}.`; }
    return null;
  }
  function show(l) {
    const t = explain(l);
    if (t === null || $('rawLines')?.checked) log(t === null ? l : `${t}   [${l}]`);
    else log(t);
  }
  function state(t, pct) { $('stateText').textContent = t; if (pct != null) { $('progress').value = pct; $('pctText').textContent = `${Math.floor(pct)}%`; } }
  function u32(...v) { const b = new Uint8Array(v.length * 4), d = new DataView(b.buffer); v.forEach((x, i) => d.setUint32(i * 4, x >>> 0, true)); return b; }
  function concat(...parts) { const n = parts.reduce((a, p) => a + p.length, 0), o = new Uint8Array(n); let i = 0; for (const p of parts) { o.set(p, i); i += p.length; } return o; }
  const enc = s => new TextEncoder().encode(s);

  function waitLine(test, ms) {
    return new Promise(resolve => {
      const off = TBSerial.onLine(l => { const r = test(l); if (r) { clearTimeout(t); off(); resolve(l); } });
      const t = setTimeout(() => { off(); resolve(null); }, ms);
    });
  }

  // ---------- link type: Wired or Bluetooth (same flashing code for both) ----------
  let mode = TBSerial.getMode();
  const isBt = () => mode === 'bluetooth';
  const linkName = () => (isBt() ? 'Bluetooth' : 'Wired');
  function showBtState() {
    if ($('otaBtName')) $('otaBtName').value = TBSerial.bluetoothName();
    if ($('otaBtSpeed')) $('otaBtSpeed').value = TBSettings.load().btSpeed || 'standard';
  }
  function applyMode(m) {
    try { TBSerial.setMode(m); mode = TBSerial.getMode(); } catch (e) { tbToast(e.message); mode = TBSerial.getMode(); }
    document.querySelectorAll('[data-ota-mode]').forEach(b => b.classList.toggle('active', b.dataset.otaMode === mode));
    if ($('wiredRow')) $('wiredRow').hidden = isBt();
    if ($('btRow')) $('btRow').hidden = !isBt();
    if ($('connHint')) $('connHint').textContent = isBt() ? 'Bluetooth module on the master. The browser asks for the device when you connect.' : 'Wired port and baud rate. Saved for every page.';
    if ($('footLinkType')) $('footLinkType').textContent = isBt() ? 'BLUETOOTH' : 'WIRED';
    showBtState(); showSaved(); refreshButtons();
  }

  // ---------- UI state ----------
  // ---------- port selection (same settings as the Connectivity page) ----------
  let ports = [];
  async function refreshPorts() {
    const sel = $('otaPort'), c = TBSettings.load();
    ports = await TBSerial.grantedPorts();
    sel.innerHTML = ports.length ? '' : '<option value="">No port yet — press “Add port”</option>';
    ports.forEach((p, i) => {
      const o = document.createElement('option'), q = p.getInfo?.() || {};
      o.value = String(i); o.textContent = `${TBSerial.label(q)} · port ${i + 1}`;
      if (q.usbVendorId === c.serialVendorId && q.usbProductId === c.serialProductId) o.selected = true;
      sel.appendChild(o);
    });
    $('otaBaud').value = String(c.serialBaud || 115200);
    showSaved();
  }
  function showSaved() {
    const t = TBSerial.savedLabel();
    if ($('otaPort')) $('otaPort').title = `Saved: ${t}`;
    if ($('footWired')) $('footWired').textContent = t;
  }
  function savePort() {
    const p = ports[Number($('otaPort').value)];
    if (!p) throw Error('Choose a port first (Add port).');
    TBSerial.selectSaved($('otaBaud').value, p.getInfo?.());
    showSaved(); log(`Wired: ${TBSerial.savedLabel()}`);
  }

  function refreshButtons() {
    const open = TBSerial.isOpen();
    ['otaPort', 'otaBaud', 'otaAddPort', 'otaSave', 'otaBtChoose', 'otaBtSpeed'].forEach(id => { if ($(id)) $(id).disabled = open || busy; });
    document.querySelectorAll('[data-ota-mode]').forEach(b => { b.disabled = open || busy; });
    $('linkConnect').disabled = open || busy;
    $('linkDisconnect').disabled = !open || busy;
    $('readDevice').disabled = !open || busy;
    $('runApp').disabled = !open || busy;
    $('flashBtn').disabled = !open || busy || !image || (image.target === 'slave' && selected.size === 0);
    $('flashBtn').textContent = flashing ? 'Flashing…' : (image ? `Flash ${image.target}` : 'Flash');
    $('flashHint').textContent = !open ? (isBt() ? 'Connect Bluetooth first.' : 'Connect the wired port.') : !image ? 'Choose a firmware file.' :
      image.target === 'slave' ? (selected.size ? `Slaves ${[...selected].sort((a, b) => a - b).join(', ')} will be updated.` : 'Read device, then tick the slaves to update.') :
      'The master application will be updated.';
  }
  function linkState(open) {
    const b = $('linkState');
    b.textContent = open ? 'Connected' : 'Not connected';
    b.className = 'badge ' + (open ? 'good' : '');
    refreshButtons();
  }

  // ---------- file analysis ----------
  function analyse(bytes, name) {
    if (bytes.length < 16) throw Error('File too small for a firmware image.');
    const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const sp = d.getUint32(0, true), rv = d.getUint32(4, true), reset = rv & ~1;
    const inside = m => (rv & 1) && reset >= m.start && reset <= m.end && sp >= m.sram[0] && sp <= m.sram[1];
    // The two flash ranges overlap (0x0800A000..0x08012BFF), so the address
    // alone is not enough: 1) the version block type, 2) the stack pointer
    // (F103 slave has 20 KB SRAM, the G0B1 master 144 KB).
    let target = null, version = 0;
    if (bytes.length >= FW_INFO + 16 && d.getUint32(FW_INFO, true) === FW_MAGIC) {
      const type = d.getUint32(FW_INFO + 8, true);
      target = type === T_MASTER ? 'master' : type === T_SLAVE ? 'slave' : null;
      version = d.getUint32(FW_INFO + 4, true);
      if (!target) throw Error(`Unknown firmware type 0x${type.toString(16)} in the version block.`);
    } else if (inside(SLAVE) && sp <= SLAVE.sram[1]) target = 'slave';
    else if (inside(MASTER)) target = 'master';
    if (!target) throw Error(`Not a master or slave application: reset vector 0x${hex8(rv)}, stack 0x${hex8(sp)} (master 0x0800A000…, slave 0x08005800…). Use the raw .bin.`);
    const m = target === 'master' ? MASTER : SLAVE;
    if (!inside(m)) throw Error(`The ${target} version block does not match the image addresses (reset 0x${hex8(rv)}, stack 0x${hex8(sp)}).`);
    if (bytes.length > m.max) throw Error(`${target} image is ${bytes.length} bytes; the bank holds ${m.max}.`);
    return { bytes, crc: crc32(bytes), target, version, name };
  }
  async function loadFile() {
    const f = $('binFile').files[0];
    image = null;
    $('tMaster').classList.remove('on'); $('tSlave').classList.remove('on');
    if (!f) { refreshButtons(); return; }
    try {
      image = analyse(new Uint8Array(await f.arrayBuffer()), f.name);
      $(image.target === 'master' ? 'tMaster' : 'tSlave').classList.add('on');
      $('fName').textContent = image.name;
      $('fSize').textContent = `${image.bytes.length.toLocaleString()} bytes`;
      $('fCrc').textContent = `0x${hex8(image.crc)}`;
      $('fVer').textContent = image.version ? ver(image.version) : 'unknown (no version block)';
      $('fNote').textContent = image.target === 'master' ? 'Master application image (0x0800A000).' : 'Slave application image (0x08005800). Read the device to choose slaves.';
      $('fNote').className = 'hint';

      log(`File: ${image.name} · ${image.target.toUpperCase()} · ${image.bytes.length} bytes · CRC 0x${hex8(image.crc)} · v${ver(image.version)}`);
    } catch (e) {
      $('fName').textContent = f.name; $('fSize').textContent = '—'; $('fCrc').textContent = '—'; $('fVer').textContent = '—';
      $('fNote').textContent = e.message; $('fNote').className = 'hint bad'; log(`File rejected: ${e.message}`);
    }
    refreshButtons();
  }

  // ---------- bootloader session ----------
  async function enterBootloader() {
    state('Waking the bootloader (software)…');
    TBSerial.clear();
    // Count what arrives, so a failure can say WHY (nothing at all / noise / other text).
    let rxBytes = 0, sample = '', acked = false;
    const offB = TBSerial.onBytes(b => {
      rxBytes += b.length;
      if (sample.length < 120) sample += String.fromCharCode.apply(null, Array.from(b)).replace(/[^\x20-\x7E]/g, '.');
    });
    const until = Date.now() + 35000;
    let next = 0;
    try {
      while (Date.now() < until) {
        if (Date.now() >= next) { await TBSerial.write('BOOT_MODE_ACTIVATE\n'); next = Date.now() + 1000; }
        const tok = await TBSerial.waitToken(['BL_READY', 'BOOT_MODE_ACTIVATED'], 400);
        if (tok === 'BOOT_MODE_ACTIVATED') { acked = true; log('Application acknowledged, restarting into the bootloader…'); next = Date.now() + 3000; }
        if (tok === 'BL_READY') { await TBSerial.wait(30); TBSerial.clear(); return; }
      }
    } finally { offB(); }
    const baud = TBSettings.load().serialBaud || 115200;
    let why;
    if (rxBytes === 0 && isBt()) {
      why = 'Connected to the Bluetooth module, but nothing came back from the board. Check: (1) the module is wired to the master PORT B (PA2/PA3) with TX/RX crossed and GND common; ' +
        '(2) the module runs at 115200 baud (many modules ship at 9600: set it once with the AT command for the baud rate); (3) the master bootloader is flashed at 0x08000000. ' +
        'If a flash starts and then stops with a timeout, choose a slower transfer speed.';
    } else if (rxBytes === 0) {
      why = 'Nothing at all came back from the board. Check: (1) board powered; (2) adapter TX → board RX and adapter RX ← board TX ' +
        '(swap them if unsure), GND connected; (3) the adapter is on PC port A (PA9/PA10) or port B (PA2/PA3) of the master; ' +
        '(4) the MASTER BOOTLOADER is flashed at 0x08000000 (flash the bootloader and the application with ST-Link; a .bin written to the wrong address erases the bootloader).';
    } else if (acked) {
      why = 'The application accepted the request and restarted, but the bootloader never answered. The master bootloader is missing or overwritten: flash the master bootloader and the application again with ST-Link (full chip erase).';
    } else if (!/[A-Z]{3,}/.test(sample)) {
      why = `${rxBytes} bytes arrived but no readable text: wrong baud rate (set ${baud}, the board uses 115200) or electrical noise. Received: "${sample.slice(0, 60)}"`;
    } else {
      why = `The board answers, but with other firmware that does not know BOOT_MODE_ACTIVATE (it is not the CALON master application with bootloader support). Received: "${sample.slice(0, 80)}". Flash the master bootloader and application with ST-Link.`;
    }
    throw Error(`No bootloader answer. ${why}`);
  }

  /* Fresh start of the master. If the application runs, enterBootloader()
   * below restarts it (software). If the master already sits in its
   * bootloader there is no restart command, so start the application first
   * and restart it again: both cases end with a clean master bootloader. */
  async function restartMaster() {
    state('Restarting the master (software)…', 1);
    TBSerial.clear();
    const lineP = waitLine(l => l.startsWith('VER app='), 800);
    await TBSerial.write('VER?');
    if (await lineP) {
      log('Master is in its bootloader: starting its application, then restarting it again…');
      TBSerial.clear();
      await TBSerial.write('GOAP');
      const tok = await TBSerial.waitToken(['STARTING_APPLICATION', 'NO_VALID_APPLICATION'], 3000);
      if (tok === 'STARTING_APPLICATION') await TBSerial.wait(1500);   // let the application initialise
    }
  }

  /* Restart every slave (master command SRST, bootloader >= 2.2.0.0). */
  async function restartSlaves(bootHex) {
    const boot = /^[0-9A-F]{8}$/.test(bootHex || '') ? parseInt(bootHex, 16) : 0;
    if (boot < 0x02020000) {
      log('Slave restart skipped: the master bootloader is older than 2.2.0.0 (no SRST command). Flash the new Master_boot, then press Read device again.');
      return;
    }
    state('Restarting all slaves (software)…', 5);
    TBSerial.clear();
    await TBSerial.write(concat(enc('SRST'), new Uint8Array([0])));
    const done = await waitLine(l => l.startsWith('SLAVE_RESET_DONE'), 30000);
    if (!done) throw Error('The master did not finish restarting the slaves (no SLAVE_RESET_DONE). Check the RS485 wiring and the master bootloader version.');
    const f = kv(done), bits = h => parseInt(h || '0', 16) >>> 0;
    if (bits(f.silent) || bits(f.refused)) log('Some slaves have older firmware and were not restarted. Update them (or power-cycle) once; the new firmware restarts on command.');
  }

  async function readVersion() {
    TBSerial.clear();
    const lineP = waitLine(l => l.startsWith('VER app='), 4000);
    await TBSerial.write('VER?');
    const line = await lineP;
    if (!line) throw Error('Bootloader did not answer VER? (old bootloader).');
    const f = Object.fromEntries(line.split(/\s+/).slice(1).map(kv => kv.split('=')));
    const app = /^[0-9A-F]{8}$/.test(f.app) ? parseInt(f.app, 16) : null;
    $('dMaster').textContent = app ? ver(app) : (f.app === 'NONE' ? 'none installed' : 'installed, version unknown');
    $('dBoot').textContent = f.boot ? ver(parseInt(f.boot, 16)) : '—';
    const crcText = { OK: ['CRC OK', 'good'], MISMATCH: ['CRC does not match the install record', 'bad'], NORECORD: ['flashed by debugger (no record)', 'warn'], NOAPP: ['no application', 'bad'] }[f.crc] || [f.crc || '—', ''];
    $('dCheck').innerHTML = `<span class="badge ${crcText[1]}">${crcText[0]}</span> <span class="hint">version check ${f.check || '?'} · slaves ${f.slave_check || '?'}</span>`;
    $('dCheck').title = `Version check ${f.check || '?'} · slave version check ${f.slave_check || '?'}`;
    return { app, raw: f };
  }

  async function scanSlaves() {
    slaves = {};
    TBSerial.clear();
    const off = TBSerial.onLine(l => {
      const m = /^SLAVE_SCAN addr=(\d+) mode=(\w+) crc=([0-9A-F]+) len=(\d+)(?: ver=([0-9A-F]{8}|UNKNOWN))?/.exec(l);
      if (m) slaves[+m[1]] = { mode: m[2], crc: m[3], len: +m[4], ver: m[5] && m[5] !== 'UNKNOWN' ? parseInt(m[5], 16) : 0 };
    });
    await TBSerial.write(concat(enc('SCAN'), new Uint8Array([0])));
    const done = await waitLine(l => l.startsWith('SLAVE_SCAN_DONE'), 30000);
    off();
    if (!done) throw Error('Slave scan did not finish.');
    selected = new Set([...selected].filter(a => slaves[a]));
    if (!selected.size) Object.keys(slaves).forEach(a => selected.add(+a));
    renderSlaves();
    log(`Found ${Object.keys(slaves).length} slave(s): ${Object.keys(slaves).join(', ') || 'none'}`);
  }

  function renderSlaves(status = {}) {
    const g = $('slaveGrid'); g.innerHTML = '';
    for (let a = 1; a <= 16; a++) {
      const s = slaves[a], st = status[a];
      const el = document.createElement('label');
      el.className = 'slave-chip' + (s ? ' present' : '') + (selected.has(a) ? ' selected' : '') + (st ? ' ' + st : '');
      el.title = `Slave ${a} = DIP switch ${dipOf(a)} (SW4…SW1)`;
      const cur = s ? (s.ver ? 'v' + ver(s.ver) : (s.mode === 'BOOT' ? 'in bootloader' : 'version ?')) : '—';
      const verLine = (s && image && image.target === 'slave' && (st === 'running' || st === 'staged'))
        ? `→ v${ver(image.version)}` : cur;
      if (s && image && image.target === 'slave') el.title += ` · installed ${cur} · file v${ver(image.version)}`;
      el.innerHTML = `<input type="checkbox" ${selected.has(a) ? 'checked' : ''} ${s ? '' : 'disabled'}><span class="chip-led"></span><span class="chip-tick">✓</span><b class="chip-name">Slave ${a}</b><span class="chip-dip">DIP ${dipOf(a)}</span><span class="chip-ver">${verLine}</span>`;
      el.querySelector('input').addEventListener('change', e => { e.target.checked ? selected.add(a) : selected.delete(a); renderSlaves(status); refreshButtons(); });
      g.appendChild(el);
    }
    slaveStatus = status;
    const found = Object.keys(slaves).map(Number).sort((a, b) => a - b);
    // one short line: slaves grouped by installed version
    const groups = {};
    found.forEach(a => { const k = slaves[a].ver ? 'v' + ver(slaves[a].ver) : (slaves[a].mode === 'BOOT' ? 'in bootloader' : 'version ?'); (groups[k] = groups[k] || []).push(a); });
    const ranges = list => list.reduce((r, a) => { const last = r[r.length - 1]; if (last && a === last[1] + 1) last[1] = a; else r.push([a, a]); return r; }, [])
      .map(([x, y]) => x === y ? `${x}` : `${x}–${y}`).join(', ');
    $('dSlaves').textContent = found.length
      ? Object.entries(groups).map(([k, list]) => `${k}: slave ${ranges(list)}`).join('  ·  ') + `  (${found.length} found)`
      : 'No slave found yet. Press Read device.';
  }
  let slaveStatus = {};
  const setChip = (a, cls) => { slaveStatus = { ...slaveStatus, [a]: cls }; renderSlaves(slaveStatus); };

  // ---------- version confirmation popup ----------
  function confirmOlder(title, text, rows, note = 'Proceed replaces the newer firmware with this older one.') {
    return new Promise(resolve => {
      $('verTitle').textContent = title; $('verText').textContent = text; $('verNote').textContent = note;
      $('verTable').innerHTML = '<tr><th>Device</th><th>Installed</th><th>New file</th></tr>' + rows.map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td></tr>`).join('');
      const m = $('verModal'); m.classList.add('show');
      const done = v => { m.classList.remove('show'); $('verProceed').onclick = $('verCancel').onclick = null; resolve(v); };
      $('verProceed').onclick = () => done(true); $('verCancel').onclick = () => done(false);
    });
  }

  // ---------- transfers ----------
  async function sendChunks(bytes, from, to) {
    for (let off = 0; off < bytes.length; off += CHUNK) {
      await TBSerial.write(bytes.slice(off, off + CHUNK));
      await TBSerial.waitAck(15000);
      const done = Math.min(off + CHUNK, bytes.length);
      state(`Sending ${done.toLocaleString()} / ${bytes.length.toLocaleString()} bytes`, from + (to - from) * done / bytes.length);
    }
  }

  async function flashMaster() {
    await enterBootloader();
    const { app } = await readVersion();
    let flags = 0;
    if (app && image.version < app) {
      const ok = await confirmOlder('Older master firmware', 'The file is older than the master application on the board.', [['Master', ver(app), ver(image.version)]]);
      if (!ok) { await TBSerial.write('GOAP'); throw Error('Cancelled. The installed master application was kept and started.'); }
      flags |= ALLOW_DOWNGRADE;
    } else if (app && image.version === app) {
      const ok = await confirmOlder('Same master firmware', 'The board already runs this firmware version.', [['Master', ver(app), ver(image.version)]],
        'Proceed flashes the same version again. Cancel keeps the board as it is.');
      if (!ok) { await TBSerial.write('GOAP'); throw Error('Cancelled. Same version already installed; the master application was started again.'); }
    }
    log(`Master: installed ${ver(app)} → new ${ver(image.version)}`);
    job = { target: 'Master', from: ver(app) };
    TBSerial.clear();
    await TBSerial.write(concat(enc('UPD2'), u32(image.bytes.length, image.crc, image.version, flags)));
    state('Version check and staging erase…', 2);
    await TBSerial.waitAck(30000);
    await sendChunks(image.bytes, 3, 90);
    if (!await TBSerial.waitToken(['IMAGE_VALID'], 20000)) throw Error('Image was not confirmed (IMAGE_VALID).');
    state('Image verified in bank 2 · installing into bank 1…', 92);
    const inst = await waitLine(l => l.startsWith('INSTALL_'), 90000);
    if (!inst || !inst.startsWith('INSTALL_OK')) throw Error(`Install failed: ${inst || 'no answer'}`);
    state('Installed · new application starting', 96);
    if ($('verifyAfter').checked) {
      await TBSerial.wait(2500);
      await enterBootloader();
      const r = await readVersion();
      if (image.version && r.app !== image.version) throw Error(`Read-back version ${ver(r.app)} differs from the file ${ver(image.version)}.`);
      if (r.raw.crc !== 'OK') throw Error(`Read-back application check: ${r.raw.crc}`);
      log(`Verified: master runs ${ver(r.app)}, CRC OK.`);
      await TBSerial.write('GOAP');
    }
    return `master ${ver(image.version)}`;
  }

  async function flashSlaves() {
    await enterBootloader();
    await readVersion();
    if (!Object.keys(slaves).length) await scanSlaves();
    const targets = [...selected].sort((a, b) => a - b);
    if (!targets.length) throw Error('Tick at least one slave.');
    const older = targets.filter(a => slaves[a]?.ver && image.version < slaves[a].ver);
    const same = targets.filter(a => slaves[a]?.ver && image.version === slaves[a].ver);
    let flags = 0;
    if (older.length || same.length) {
      const rows = [...older, ...same].sort((a, b) => a - b).map(a => [`Slave ${a} (DIP ${dipOf(a)})`, ver(slaves[a].ver), `${ver(image.version)}${older.includes(a) ? ' · older' : ' · same'}`]);
      const title = older.length ? 'Older slave firmware' : 'Same slave firmware';
      const text = older.length
        ? `The file is older than the firmware on slave${older.length > 1 ? 's' : ''} ${older.join(', ')}${same.length ? `, and the same as on ${same.join(', ')}` : ''}.`
        : `Slave${same.length > 1 ? 's' : ''} ${same.join(', ')} already run${same.length > 1 ? '' : 's'} this firmware version.`;
      const note = older.length ? 'Proceed installs this older firmware on the listed slaves.' : 'Proceed flashes the same version again. Cancel keeps every slave as it is.';
      const ok = await confirmOlder(title, text, rows, note);
      if (!ok) { await TBSerial.write('GOAP'); throw Error('Cancelled. No slave was changed.'); }
      if (older.length) flags |= ALLOW_DOWNGRADE;
    }
    const mask = targets.reduce((m, a) => m | (1 << a), 0) >>> 0;
    job = { target: 'Slave', slaves: targets.join(', '), from: targets.map(a => `${a}: ${slaves[a]?.ver ? ver(slaves[a].ver) : '?'}`).join(' · ') };
    slaveStatus = {}; targets.forEach(a => slaveStatus[a] = 'running'); renderSlaves(slaveStatus);
    TBSerial.clear();
    await TBSerial.write(concat(enc('SLV3'), u32(image.bytes.length, image.crc, mask, flags), new Uint8Array([0])));
    await TBSerial.waitAck(8000);
    await sendChunks(image.bytes, 1, 20);
    const result = {};
    const off = TBSerial.onLine(l => {
      let m;
      if ((m = /^SLAVE_PROGRESS addr=(\d+) pct=(\d+)/.exec(l))) {
        const i = targets.indexOf(+m[1]);
        state(`Slave ${m[1]}: ${m[2]}%`, 20 + 70 * (i + (+m[2]) / 100) / targets.length);
      } else if ((m = /^SLAVE (\d+) STAGED/.exec(l))) { setChip(+m[1], 'staged'); }
      else if ((m = /^SLAVE (\d+) ACTIVATE/.exec(l))) { state(`Slave ${m[1]}: switching to the new firmware`, 92); }
      else if ((m = /^SLAVE (\d+) OK/.exec(l))) { result[m[1]] = 'OK'; setChip(+m[1], 'ok'); }
      else if ((m = /^SLAVE (\d+) FAIL:(\w+)/.exec(l))) { result[m[1]] = m[2]; setChip(+m[1], 'fail'); }   // explained by show()
    });
    const end = await waitLine(l => l.startsWith('SLAVE_OTA_SUCCESS') || l.startsWith('SLAVE_OTA_ERROR'), 120000 + targets.length * 120000);
    off();
    job.perSlave = targets.map(a => `${a}: ${result[a] || 'no answer'}`).join(' · ');
    if (image.version) targets.filter(a => result[a] === 'OK').forEach(a => { if (slaves[a]) slaves[a].ver = image.version; });
    renderSlaves(slaveStatus);
    await TBSerial.write('GOAP');
    if (!end || !end.startsWith('SLAVE_OTA_SUCCESS')) throw Error(`Some slaves failed: ${Object.entries(result).filter(([, v]) => v !== 'OK').map(([a, v]) => `${a} (${v})`).join(', ') || 'no answer'}`);
    return `slaves ${targets.join(',')} ${ver(image.version)}`;
  }

  // ---------- actions ----------
  // Details of the running flash job, stored in the transfer history.
  let job = {};
  function historyRecord(result, evidence, t0) {
    window.TBHistory?.record({
      method: linkName(), link: TBSerial.savedLabel(), deviceId: TBSettings.load().deviceId,
      target: job.target || (image ? (image.target === 'master' ? 'Master' : 'Slave') : '—'),
      slaves: job.slaves || '', fromVersion: job.from || '', toVersion: image?.version ? ver(image.version) : 'unknown',
      perSlave: job.perSlave || '', fileName: image?.name, bytes: image?.bytes.length,
      crc32: image ? `0x${hex8(image.crc)}` : '', duration: `${((Date.now() - t0) / 1000).toFixed(1)} s`,
      startedAt: new Date(t0).toISOString(), result, evidence
    });
  }
  /* Flash panel highlight: is-flashing while the firmware is being sent,
   * is-done (green) or is-failed (red) for a few seconds afterwards. */
  let flashMark = null;
  function flashLook(kind) {
    const p = document.querySelector('.flash-panel'); if (!p) return;
    clearTimeout(flashMark);
    p.classList.remove('is-flashing', 'is-done', 'is-failed');
    if (kind) p.classList.add(kind);
    if (kind === 'is-done' || kind === 'is-failed') flashMark = setTimeout(() => p.classList.remove(kind), 6000);
  }
  const run = (name, f) => async () => {
    if (busy) return;
    busy = true; flashing = name === 'Flash'; refreshButtons();
    if (flashing) flashLook('is-flashing');
    const t0 = Date.now();
    job = {};
    try {
      const what = await f();
      if (what) {
        state(`Done · ${what}`, 100); tbToast('Flash complete');
        if (name === 'Flash') { historyRecord('SUCCESS', what, t0); flashLook('is-done'); }
      } else if (name === 'Flash') flashLook(null);
    } catch (e) {
      state(`${name} stopped`); log(`ERROR: ${e.message}`); tbToast(e.message);
      if (name === 'Flash') { historyRecord(/^Cancelled/.test(e.message) ? 'CANCELLED' : 'FAILED', e.message, t0); flashLook('is-failed'); }
    } finally { busy = false; flashing = false; refreshButtons(); }
  };

  window.TBWiredOta = { analyse, crc32 };   // for tests / console use

  document.addEventListener('DOMContentLoaded', () => {
    let lastNoise = '';
    TBSerial.onLine(l => {
      if (/^(BL_READY|BOOTLOADER HELLO)$/.test(l)) { if (lastNoise !== l) show(l); lastNoise = l; return; }
      lastNoise = ''; show(l);
    });
    TBSerial.onState(linkState);
    $('otaAddPort').addEventListener('click', run('Add port', async () => { await TBSerial.authorize($('otaBaud').value); await refreshPorts(); log(`Port added: ${TBSerial.savedLabel()}`); }));
    $('otaSave').addEventListener('click', run('Save', async () => { savePort(); tbToast('Wired connection saved'); }));
    $('linkConnect').addEventListener('click', run('Connect', async () => {
      TBSerial.setMode(mode);
      if (!isBt() && ports.length && $('otaPort').value !== '') savePort();   // connect uses what is shown
      await TBSerial.connect();
      showBtState(); showSaved();
      log(`Connected: ${TBSerial.savedLabel()}${isBt() && TBSerial.bluetoothService() ? ' · ' + TBSerial.bluetoothService() : ''}`);
    }));
    $('linkDisconnect').addEventListener('click', run('Disconnect', async () => { await TBSerial.close(); log('Disconnected.'); }));
    // Wired / Bluetooth tabs and the Bluetooth device controls
    document.querySelectorAll('[data-ota-mode]').forEach(b => b.addEventListener('click', () => { if (!TBSerial.isOpen() && !busy) applyMode(b.dataset.otaMode); }));
    $('otaBtChoose')?.addEventListener('click', run('Choose device', async () => { TBSerial.setMode('bluetooth'); const n = await TBSerial.chooseBluetooth(); showBtState(); showSaved(); log(`Bluetooth device: ${n}`); }));
    $('otaBtSpeed')?.addEventListener('change', () => { TBSettings.save({ ...TBSettings.load(), btSpeed: $('otaBtSpeed').value }); tbToast('Transfer speed saved'); });
    const wantMode = new URLSearchParams(location.search).get('mode');
    applyMode(wantMode === 'bluetooth' || wantMode === 'wired' ? wantMode : TBSerial.getMode());
    $('binFile').addEventListener('change', loadFile);
    $('readDevice').addEventListener('click', run('Read', async () => {
      const fresh = $('resetFirst').checked;
      if (fresh) await restartMaster();            // 1. master: software restart
      await enterBootloader();
      const v = await readVersion();
      if (fresh) await restartSlaves(v.raw.boot);  // 2. all slaves: software restart, DIP read afresh
      await scanSlaves();                          // 3. read the exact devices
      state('Device read · bootloader waiting for a command');
    }));
    $('runApp').addEventListener('click', run('Run', async () => {
      TBSerial.clear(); await TBSerial.write('GOAP');
      const l = await waitLine(x => x.startsWith('STARTING_APPLICATION') || x.startsWith('NO_VALID_APPLICATION'), 3000);
      state(l || 'Run request sent (bootloader may not be active)');
    }));
    $('flashBtn').addEventListener('click', run('Flash', () => image.target === 'master' ? flashMaster() : flashSlaves()));
    $('selAll').addEventListener('click', () => { Object.keys(slaves).forEach(a => selected.add(+a)); renderSlaves(slaveStatus); refreshButtons(); });
    $('selNone').addEventListener('click', () => { selected.clear(); renderSlaves(slaveStatus); refreshButtons(); });
    $('clearConsole').addEventListener('click', () => { $('console').textContent = 'Console cleared.'; });
    if (!TBSerial.isSupported()) log('This browser has no Web Serial: use Chrome or Edge on localhost or HTTPS.');
    if ('serial' in navigator) { navigator.serial.addEventListener('connect', refreshPorts); navigator.serial.addEventListener('disconnect', refreshPorts); }
    renderSlaves(); linkState(false); showSaved(); $('otaBaud').value = String(TBSettings.load().serialBaud || 115200);
    refreshPorts().catch(e => log(`Port list: ${e.message}`));
  });
})();
