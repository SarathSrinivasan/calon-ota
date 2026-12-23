/* Wired link (Web Serial). Shared by connectivity.html and ota.html.
 * The port and baud rate are chosen once on the Connectivity page and saved;
 * every other page reopens that saved port. Port names (COMx) are not
 * available to web pages, so a port is identified by its USB VID/PID. */
(() => {
  const enc = new TextEncoder();
  let port = null, reader = null, writer = null, open = false;
  let bytes = [];                     // raw receive buffer for protocol waits
  let lineBuf = '';
  const lineListeners = new Set();
  const stateListeners = new Set();
  const byteListeners = new Set();     // raw chunks, for the terminal HEX view

  const hex4 = n => (n ?? 0).toString(16).toUpperCase().padStart(4, '0');
  const cfg = () => TBSettings.load();

  function label(info) {
    if (!info || info.usbVendorId == null) return 'USB serial adapter';
    return `USB serial adapter · VID ${hex4(info.usbVendorId)} · PID ${hex4(info.usbProductId)}`;
  }
  function savedLabel() {
    const c = cfg();
    if (c.serialVendorId == null) return 'No port selected';
    return `${label({ usbVendorId: c.serialVendorId, usbProductId: c.serialProductId })} · ${c.serialBaud || 115200} baud`;
  }
  function emitState() { stateListeners.forEach(f => f(open)); }
  function emitLine(t) { lineListeners.forEach(f => f(t)); }

  async function pump() {
    try {
      while (open) {
        const r = await reader.read();
        if (r.done) break;
        if (!r.value) continue;
        for (const b of r.value) bytes.push(b);
        byteListeners.forEach(f => f(r.value));
        if (bytes.length > 65536) bytes.splice(0, bytes.length - 65536);
        lineBuf += new TextDecoder().decode(r.value).replace(/[^\x09\x0A\x0D\x20-\x7E]/g, '');
        let i;
        while ((i = lineBuf.indexOf('\n')) >= 0) {
          const line = lineBuf.slice(0, i).replace(/\r/g, '').trim();
          lineBuf = lineBuf.slice(i + 1);
          if (line) emitLine(line);
        }
        if (lineBuf.length > 2048) { emitLine(lineBuf.trim()); lineBuf = ''; }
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

  async function connect() {
    if (open) return;
    if (!('serial' in navigator)) throw Error('This browser has no Web Serial. Use Chrome or Edge (localhost or HTTPS).');
    if (window.TBMQTT?.isConnected?.()) throw Error('Wireless (MQTT) is connected. Disconnect it first.');
    let p = await findSaved();
    if (!p) {
      // New PC / new adapter: nothing allowed yet. Let the user pick it now
      // (this runs inside the Connect click, so the browser allows the dialog).
      try { p = await authorize(cfg().serialBaud); }
      catch (e) { throw Error(e.name === 'NotFoundError' ? 'No port chosen. Plug in the USB adapter and press Connect again.' : e.message); }
    }
    if (p.readable || p.writable) throw Error('This port is open in another tab or program (serial monitor). Close it and retry.');
    const baud = Number(cfg().serialBaud) || 115200;
    TBSettings.claimLink('usart');
    try {
      await p.open({ baudRate: baud, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none', bufferSize: 65536 });
      port = p; reader = p.readable.getReader(); writer = p.writable.getWriter();
      open = true; bytes = []; lineBuf = '';
      pump(); emitState();
    } catch (e) {
      TBSettings.releaseLink('usart');
      if (e.name === 'InvalidStateError') throw Error('The port is already open (another tab or program). Close it and retry.');
      if (e.name === 'NetworkError') throw Error('Windows could not open the port. Close any other serial program (CubeIDE terminal, PuTTY, Tera Term), unplug/replug the adapter, then Connect again. Check the USB driver (CH340/CP210x/FTDI) is installed.');
      throw e;
    }
  }

  async function close() {
    const was = open; open = false;
    try { await reader?.cancel(); } catch {}
    try { reader?.releaseLock(); } catch {}
    try { writer?.releaseLock(); } catch {}
    try { await port?.close(); } catch {}
    port = reader = writer = null;
    TBSettings.releaseLink('usart');
    if (was) emitState();
  }

  async function write(data) {
    if (!writer) throw Error('Wired port is not connected.');
    await writer.write(typeof data === 'string' ? enc.encode(data) : data);
  }

  const wait = ms => new Promise(r => setTimeout(r, ms));
  /* Bytes -> text in 4 KB pieces. Spreading 64 KB into one call
   * (String.fromCharCode(...bytes)) overflows the call stack on some PCs. */
  function toText(arr) {
    let s = '';
    for (let i = 0; i < arr.length; i += 4096) s += String.fromCharCode.apply(null, arr.slice(i, i + 4096));
    return s;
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

  window.TBSerial = {
    isSupported: () => 'serial' in navigator,
    isOpen: () => open,
    grantedPorts, authorize, selectSaved, connect, close, write, clear,
    waitToken, waitAck, asText, label, savedLabel, wait,
    onLine: f => { lineListeners.add(f); return () => lineListeners.delete(f); },
    onState: f => { stateListeners.add(f); return () => stateListeners.delete(f); },
    onBytes: f => { byteListeners.add(f); return () => byteListeners.delete(f); }
  };
  window.addEventListener('beforeunload', () => { if (open) close(); });
  if ('serial' in navigator) {
    navigator.serial.addEventListener('disconnect', e => {
      if (open && e.target === port) { emitLine('[link error] USB adapter was unplugged.'); close(); }
    });
  }
})();
