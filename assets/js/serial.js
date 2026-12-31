/* Link to the board. Two interchangeable byte links with the same API:
 *   Wired      USB-serial adapter           (Web Serial)
 *   Bluetooth  Bluetooth module on the master (Web Bluetooth, serial-bridge service)
 * Everything above this file (flashing, console, send-message) works the same
 * on both. The mode is chosen with setMode() and remembered per browser.
 *
 * Wired: the port and baud rate are chosen once on the Connectivity page and
 * saved; port names (COMx) are not available to web pages, so a port is
 * identified by its USB VID/PID.
 * Bluetooth: the browser asks for the device each time the page is opened
 * (a web page cannot silently reuse a Bluetooth device). */
(() => {
  const enc = new TextEncoder();
  const MODE_KEY = 'testingBootloader.byteLink';
  let mode = localStorage.getItem(MODE_KEY) === 'bluetooth' ? 'bluetooth' : 'wired';

  let port = null, reader = null, writer = null, open = false;     // wired
  let btDevice = null, btNotify = null, btWriteChar = null, btService = '';   // bluetooth
  let bytes = [];                     // raw receive buffer for protocol waits
  let lineBuf = '';
  const lineListeners = new Set();
  const stateListeners = new Set();
  const byteListeners = new Set();    // raw chunks, for the terminal HEX view

  const hex4 = n => (n ?? 0).toString(16).toUpperCase().padStart(4, '0');
  const cfg = () => TBSettings.load();
  const wait = ms => new Promise(r => setTimeout(r, ms));

  /* Bytes -> text in 4 KB pieces. Spreading 64 KB into one call
   * (String.fromCharCode(...bytes)) overflows the call stack on some PCs. */
  function toText(arr) {
    let s = '';
    for (let i = 0; i < arr.length; i += 4096) s += String.fromCharCode.apply(null, arr.slice(i, i + 4096));
    return s;
  }

  function label(info) {
    if (!info || info.usbVendorId == null) return 'USB serial adapter';
    return `USB serial adapter · VID ${hex4(info.usbVendorId)} · PID ${hex4(info.usbProductId)}`;
  }
  function wiredLabel() {
    const c = cfg();
    if (c.serialVendorId == null) return 'No port selected';
    return `${label({ usbVendorId: c.serialVendorId, usbProductId: c.serialProductId })} · ${c.serialBaud || 115200} baud`;
  }
  function btLabel() {
    const c = cfg(), name = btDevice?.name || c.btName;
    return name ? `Bluetooth · ${name}` : 'No Bluetooth device chosen';
  }
  const savedLabel = () => (mode === 'bluetooth' ? btLabel() : wiredLabel());

  function emitState() { stateListeners.forEach(f => f(open)); }
  function emitLine(t) { lineListeners.forEach(f => f(t)); }

  /* One entry for received data, whatever the link. */
  function ingest(value) {
    for (const b of value) bytes.push(b);
    byteListeners.forEach(f => f(value));
    if (bytes.length > 65536) bytes.splice(0, bytes.length - 65536);
    lineBuf += new TextDecoder().decode(value).replace(/[^\x09\x0A\x0D\x20-\x7E]/g, '');
    let i;
    while ((i = lineBuf.indexOf('\n')) >= 0) {
      const line = lineBuf.slice(0, i).replace(/\r/g, '').trim();
      lineBuf = lineBuf.slice(i + 1);
      if (line) emitLine(line);
    }
    if (lineBuf.length > 2048) { emitLine(lineBuf.trim()); lineBuf = ''; }
  }

  /* ------------------------------ mode ------------------------------ */
  function setMode(m) {
    if (open) throw Error('Disconnect first, then change the link type.');
    mode = m === 'bluetooth' ? 'bluetooth' : 'wired';
    localStorage.setItem(MODE_KEY, mode);
  }
  const supports = m => (m === 'bluetooth' ? 'bluetooth' in navigator : 'serial' in navigator);

  /* ------------------------------ wired ------------------------------ */
  async function pump() {
    try {
      while (open) {
        const r = await reader.read();
        if (r.done) break;
        if (r.value) ingest(r.value);
      }
    } catch (e) {
      if (open) emitLine(`[link error] ${e.message}`);
    }
    if (open) await close();
  }

  async function grantedPorts() {
    if (!('serial' in navigator)) return [];
    return navigator.serial.getPorts();
  }

  async function authorize(baud) {
    if (!('serial' in navigator)) throw Error('This browser has no Web Serial. Use Chrome or Edge (localhost or HTTPS).');
    const p = await navigator.serial.requestPort();
    const info = p.getInfo?.() || {};
    TBSettings.save({ ...cfg(), serialVendorId: info.usbVendorId ?? null, serialProductId: info.usbProductId ?? null, serialBaud: String(baud || cfg().serialBaud || 115200) });
    return p;
  }

  function selectSaved(baud, info) {
    TBSettings.save({ ...cfg(), serialVendorId: info?.usbVendorId ?? null, serialProductId: info?.usbProductId ?? null, serialBaud: String(baud) });
  }

  async function findSaved() {
    const c = cfg(), ports = await grantedPorts();
    return ports.find(p => { const q = p.getInfo?.() || {}; return q.usbVendorId === c.serialVendorId && q.usbProductId === c.serialProductId; }) || (ports.length === 1 ? ports[0] : null);
  }

  async function wiredConnect() {
    if (!('serial' in navigator)) throw Error('Wired needs Google Chrome or Microsoft Edge (version 89 or newer) on a desktop PC, opened from localhost, https or the local file.');
    let p = await findSaved();
    if (!p) {
      // New PC / new adapter: nothing allowed yet. Let the user pick it now
      // (this runs inside the Connect click, so the browser allows the dialog).
      try { p = await authorize(cfg().serialBaud); }
      catch (e) { throw Error(e.name === 'NotFoundError' ? 'No port chosen. Plug in the USB adapter and press Connect again.' : e.message); }
    }
    if (p.readable || p.writable) throw Error('This port is open in another tab or program (serial monitor). Close it and retry.');
    const baud = Number(cfg().serialBaud) || 115200;
    TBSettings.claimLink('wired');
    try {
      await p.open({ baudRate: baud, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none', bufferSize: 65536 });
      port = p; reader = p.readable.getReader(); writer = p.writable.getWriter();
      open = true; bytes = []; lineBuf = '';
      pump(); emitState();
    } catch (e) {
      TBSettings.releaseLink('wired');
      if (e.name === 'InvalidStateError') throw Error('The port is already open (another tab or program). Close it and retry.');
      if (e.name === 'NetworkError') throw Error('Windows could not open the port. Close any other serial program (CubeIDE terminal, PuTTY, Tera Term), unplug/replug the adapter, then Connect again. Check the USB driver (CH340/CP210x/FTDI) is installed.');
      throw e;
    }
  }

  async function wiredClose() {
    try { await reader?.cancel(); } catch {}
    try { reader?.releaseLock(); } catch {}
    try { writer?.releaseLock(); } catch {}
    try { await port?.close(); } catch {}
    port = reader = writer = null;
    TBSettings.releaseLink('wired');
  }

  /* --------------------------- bluetooth --------------------------- */
  /* Serial-over-Bluetooth-LE services used by the common bridge modules.
   * tx = notifications from the module (data from the board),
   * rx = characteristic the PC writes to (data to the board). */
  const BT_PROFILES = [
    { name: 'Nordic serial service', service: '6e400001-b5a3-f393-e0a9-e50e24dcca9e', tx: '6e400003-b5a3-f393-e0a9-e50e24dcca9e', rx: '6e400002-b5a3-f393-e0a9-e50e24dcca9e' },
    { name: 'Serial service FFE0', service: 0xffe0, tx: 0xffe1, rx: 0xffe1 },
    { name: 'Transparent serial service', service: '49535343-fe7d-4ae5-8fa9-9fafd205e455', tx: '49535343-1e4d-4bd9-ba61-23c647249616', rx: '49535343-8841-43f4-a8d4-ecbe34729bb3' },
    { name: 'Serial service FFF0', service: 0xfff0, tx: 0xfff1, rx: 0xfff2 }
  ];
  const BT_SPEEDS = {            // bytes per Bluetooth write, pause between writes (ms)
    safe: { chunk: 20, delay: 28 },
    standard: { chunk: 20, delay: 12 },
    fast: { chunk: 100, delay: 8 }
  };
  const btSpeed = () => BT_SPEEDS[cfg().btSpeed] || BT_SPEEDS.standard;

  function btFriendly(e) {
    if (e?.name === 'NotFoundError') return Error('No Bluetooth device chosen (or none found). Power the master, keep the module close to the PC and try again.');
    if (e?.name === 'SecurityError') return Error('Bluetooth was blocked by the browser. Allow Bluetooth for this page, and open it from localhost, https or the local file.');
    if (e?.name === 'NetworkError') return Error('Could not connect to the Bluetooth module. Make sure no phone or other PC is connected to it (a module accepts one connection), then try again.');
    return e;
  }

  async function btPick() {
    if (!('bluetooth' in navigator)) throw Error('Bluetooth needs Google Chrome or Microsoft Edge on a desktop PC with Bluetooth, opened from localhost, https or the local file.');
    try {
      const dev = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: BT_PROFILES.map(p => p.service) });
      btDevice = dev;
      TBSettings.save({ ...cfg(), btName: dev.name || 'Bluetooth device' });
      return dev;
    } catch (e) { throw btFriendly(e); }
  }

  function onBtData(ev) {
    const v = ev.target.value;
    ingest(new Uint8Array(v.buffer, v.byteOffset, v.byteLength).slice());
  }
  function onBtLost() {
    if (open) { emitLine('[link error] Bluetooth connection lost.'); close(); }
  }

  async function btConnect() {
    if (!('bluetooth' in navigator)) throw Error('Bluetooth needs Google Chrome or Microsoft Edge on a desktop PC with Bluetooth, opened from localhost, https or the local file.');
    TBSettings.claimLink('bluetooth');
    try {
      if (!btDevice) await btPick();
      btDevice.removeEventListener('gattserverdisconnected', onBtLost);
      btDevice.addEventListener('gattserverdisconnected', onBtLost);
      let server;
      try { server = await btDevice.gatt.connect(); } catch (e) { throw btFriendly(e); }
      let found = null;
      for (const p of BT_PROFILES) {
        try {
          const svc = await server.getPrimaryService(p.service);
          const txc = await svc.getCharacteristic(p.tx);
          const rxc = p.rx === p.tx ? txc : await svc.getCharacteristic(p.rx);
          found = { p, txc, rxc };
          break;
        } catch { /* try the next known service */ }
      }
      if (!found) {
        try { server.disconnect(); } catch {}
        throw Error('This device is not a Bluetooth serial module (no serial service found). Choose the module that is wired to the master.');
      }
      await found.txc.startNotifications();
      found.txc.addEventListener('characteristicvaluechanged', onBtData);
      btNotify = found.txc; btWriteChar = found.rxc; btService = found.p.name;
      open = true; bytes = []; lineBuf = '';
      emitState();
    } catch (e) {
      TBSettings.releaseLink('bluetooth');
      throw e;
    }
  }

  async function btClose() {
    try { btNotify?.removeEventListener('characteristicvaluechanged', onBtData); } catch {}
    try { await btNotify?.stopNotifications(); } catch {}
    try { btDevice?.removeEventListener('gattserverdisconnected', onBtLost); } catch {}
    try { if (btDevice?.gatt?.connected) btDevice.gatt.disconnect(); } catch {}
    btNotify = btWriteChar = null;
    TBSettings.releaseLink('bluetooth');
  }

  async function btWrite(data) {
    const { chunk, delay } = btSpeed();
    for (let i = 0; i < data.length; i += chunk) {
      if (!open || !btWriteChar) throw Error('Bluetooth is not connected.');
      const part = data.slice(i, i + chunk);
      for (let attempt = 0; ; attempt++) {
        try {
          if (btWriteChar.properties.writeWithoutResponse) await btWriteChar.writeValueWithoutResponse(part);
          else await btWriteChar.writeValue(part);
          break;
        } catch (e) {
          if (attempt >= 4) throw Error(`Bluetooth write failed: ${e.message}`);
          await wait(30);          // "GATT operation already in progress": retry shortly
        }
      }
      if (delay) await wait(delay);
    }
  }

  /* ------------------------------ common ------------------------------ */
  async function connect() {
    if (open) return;
    if (window.TBMQTT?.isConnected?.()) throw Error('The wireless link is connected. Disconnect it first.');
    if (mode === 'bluetooth') await btConnect(); else await wiredConnect();
  }

  async function close() {
    const was = open; open = false;
    if (mode === 'bluetooth') await btClose(); else await wiredClose();
    if (was) emitState();
  }

  async function write(data) {
    const u8 = typeof data === 'string' ? enc.encode(data) : data;
    if (mode === 'bluetooth') {
      if (!open) throw Error('Bluetooth is not connected.');
      return btWrite(u8);
    }
    if (!writer) throw Error('Wired port is not connected.');
    await writer.write(u8);
  }

  const asText = () => toText(bytes.slice(-8192));
  function clear() { bytes = []; }

  /* Wait for one of several text tokens in the raw stream. Returns the token. */
  async function waitToken(tokens, ms) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      const raw = toText(bytes);
      for (const t of tokens) {
        const i = raw.indexOf(t);
        if (i >= 0) { bytes.splice(0, i + t.length); return t; }
      }
      await wait(15);
    }
    return null;
  }

  /* ACK 0x06 / NAK 0x15 from the bootloader. Text before a NAK is the reason. */
  async function waitAck(ms) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      const a = bytes.indexOf(0x06), n = bytes.indexOf(0x15);
      const i = a < 0 ? n : n < 0 ? a : Math.min(a, n);
      if (i >= 0) {
        const v = bytes[i];
        const text = toText(bytes.slice(Math.max(0, i - 512), i)).replace(/[^\x20-\x7E\r\n]/g, '').trim().split(/\r?\n/).filter(Boolean).pop() || '';
        bytes.splice(0, i + 1);
        if (v === 0x15) throw Error(text || 'Bootloader refused (NAK)');
        return;
      }
      await wait(5);
    }
    throw Error('No answer from the bootloader (ACK timeout)');
  }

  window.TBSerial = window.TBLink = {
    isSupported: () => supports(mode),
    supports,
    isOpen: () => open,
    getMode: () => mode,
    setMode,
    // wired
    grantedPorts, authorize, selectSaved,
    // bluetooth
    chooseBluetooth: async () => { if (open) throw Error('Disconnect first.'); await btPick(); return btDevice.name || 'Bluetooth device'; },
    /* use a device the browser already remembers (navigator.bluetooth.getDevices) */
    useBluetoothDevice: dev => { if (open) throw Error('Disconnect first.'); btDevice = dev; TBSettings.save({ ...cfg(), btName: dev?.name || 'Bluetooth device' }); },
    currentBluetoothDevice: () => btDevice,
    bluetoothName: () => btDevice?.name || cfg().btName || '',
    bluetoothService: () => btService,
    bluetoothSpeeds: BT_SPEEDS,
    connect, close, write, clear,
    waitToken, waitAck, asText, label, savedLabel, wiredLabel, bluetoothLabel: btLabel, wait,
    onLine: f => { lineListeners.add(f); return () => lineListeners.delete(f); },
    onState: f => { stateListeners.add(f); return () => stateListeners.delete(f); },
    onBytes: f => { byteListeners.add(f); return () => byteListeners.delete(f); }
  };
  window.addEventListener('beforeunload', () => { if (open) close(); });
  if ('serial' in navigator) {
    navigator.serial.addEventListener('disconnect', e => {
      if (open && mode === 'wired' && e.target === port) { emitLine('[link error] USB adapter was unplugged.'); close(); }
    });
  }
})();
