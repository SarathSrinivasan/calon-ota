/* Connectivity page: Wired (port + baud) and Wireless. */
(() => {
  const $ = id => document.getElementById(id);
  const MODE_KEY = 'testingBootloader.linkMode';

  function log(text) {
    const el = $('console'); if (!el) return;
    el.textContent += `\n[${new Date().toLocaleTimeString()}] ${text}`;
    el.scrollTop = el.scrollHeight;
  }

  function showMode(mode) {
    localStorage.setItem(MODE_KEY, mode);
    document.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
    $('wiredCfg').hidden = mode !== 'wired';
    $('wirelessCfg').hidden = mode !== 'wireless';
    if ($('bluetoothCfg')) $('bluetoothCfg').hidden = mode !== 'bluetooth';
    if ($('wiredTerm')) $('wiredTerm').hidden = mode !== 'wired';
    if ($('wirelessTerm')) $('wirelessTerm').hidden = mode !== 'wireless';
    if ($('bluetoothTerm')) $('bluetoothTerm').hidden = mode !== 'bluetooth';
  }

  // ---------------- wired ----------------
  let ports = [];
  async function refreshPorts() {
    const sel = $('portSelect'), c = TBSettings.load();
    ports = await TBSerial.grantedPorts();
    sel.innerHTML = ports.length ? '' : '<option value="">No port yet — press “Add port”</option>';
    ports.forEach((p, i) => {
      const o = document.createElement('option');
      o.value = String(i); o.textContent = `${TBSerial.label(p.getInfo?.())} · port ${i + 1}`;
      const q = p.getInfo?.() || {};
      if (q.usbVendorId === c.serialVendorId && q.usbProductId === c.serialProductId) o.selected = true;
      sel.appendChild(o);
    });
    $('baudSelect').value = String(c.serialBaud || 115200);
    showSaved();
  }
  function showSaved() {
    const t = TBSerial.savedLabel();
    $('wiredSaved').textContent = t;
    $('wiredSaved').className = 'status ' + (TBSettings.load().serialVendorId == null ? 'muted' : 'good');
    if ($('footWired')) $('footWired').textContent = t;
  }
  async function saveWired() {
    const p = ports[Number($('portSelect').value)];
    if (!p) throw Error('Choose a port first (Add port).');
    TBSerial.selectSaved($('baudSelect').value, p.getInfo?.());
    showSaved(); tbToast('Wired connection saved'); log(`Wired: ${TBSerial.savedLabel()}`);
  }
  async function testWired() {
    TBSerial.setMode('wired');
    await saveWired();
    if (TBSerial.isOpen()) { log('Port is already open (Send message). Received data appears below as RX.'); return; }
    log('Opening the port for 3 s, listening…');
    await TBSerial.connect();
    await TBSerial.wait(3000);   // received lines are printed by the terminal as RX
    await TBSerial.close();
    log('Port opened and closed again. If nothing was printed, the board may simply be quiet; the Firmware OTA page wakes it up.');
  }

  // ---------------- bluetooth ----------------
  function showBt() {
    const name = TBSerial.bluetoothName();
    if ($('btName')) $('btName').value = name;
    if ($('btSaved')) { $('btSaved').textContent = name ? `Bluetooth · ${name}` : 'No device chosen'; $('btSaved').className = 'status ' + (name ? 'good' : 'muted'); }
    if ($('footBt')) $('footBt').textContent = name || 'No device chosen';
    if ($('btSpeed')) $('btSpeed').value = TBSettings.load().btSpeed || 'standard';
  }
  async function chooseBt() {
    TBSerial.setMode('bluetooth');
    const name = await TBSerial.chooseBluetooth();
    showBt(); tbToast('Bluetooth device chosen'); log(`Bluetooth: ${name}`);
  }
  async function testBt() {
    TBSerial.setMode('bluetooth');
    log('Connecting to the Bluetooth module for 3 s, listening…');
    await TBSerial.connect();
    showBt();
    await TBSerial.wait(3000);   // received lines are printed by the terminal as RX
    const svc = TBSerial.bluetoothService();
    await TBSerial.close();
    log(`Bluetooth connected (${svc || 'serial service'}) and closed again. If nothing was printed, the board may simply be quiet; the Firmware page wakes it up.`);
  }

  // ---------------- wireless ----------------
  const FIELDS = ['scheme', 'host', 'port', 'path', 'username', 'password', 'deviceId', 'clientId', 'qos', 'rxTopic', 'statusTopic'];
  function urlText(c) { let p = c.path || '/mqtt'; if (!p.startsWith('/')) p = '/' + p; return `${c.scheme}://${c.host}:${c.port}${p}`; }
  function loadWireless() { const c = TBSettings.load(); FIELDS.forEach(k => { if ($('cfg_' + k)) $('cfg_' + k).value = c[k] ?? ''; }); $('mqttUrlPreview').textContent = urlText(c); }
  function saveWireless() {
    const n = { ...TBSettings.load() };
    FIELDS.forEach(k => { if ($('cfg_' + k)) n[k] = $('cfg_' + k).value.trim(); });
    if (!n.host || !n.port || !n.deviceId || !n.rxTopic || !n.statusTopic) throw Error('Host, port, device ID and both topics are required.');
    if (!/^\d+$/.test(n.port) || +n.port < 1 || +n.port > 65535) throw Error('Port must be 1–65535.');
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(n.deviceId)) throw Error('Device ID: letters, digits, _ and - only.');
    TBSettings.save(n); $('mqttUrlPreview').textContent = urlText(n);
    if ($('profileBroker')) $('profileBroker').textContent = `${n.host}:${n.port}`;
    tbToast('Wireless connection saved');
  }

  const safe = f => async () => { try { await f(); } catch (e) { log(`ERROR: ${e.message}`); tbToast(e.message); } };

  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => showMode(b.dataset.mode)));
    const fromHash = ['wired', 'wireless', 'bluetooth'].find(m => location.hash === '#' + m);
    showMode(fromHash || (localStorage.getItem(MODE_KEY) || 'wired'));
    $('btChoose')?.addEventListener('click', safe(chooseBt));
    $('btTest')?.addEventListener('click', safe(testBt));
    $('btSpeed')?.addEventListener('change', () => { TBSettings.save({ ...TBSettings.load(), btSpeed: $('btSpeed').value }); tbToast('Transfer speed saved'); });
    showBt();
    $('addPort').addEventListener('click', safe(async () => { await TBSerial.authorize($('baudSelect').value); await refreshPorts(); log('Port added.'); }));
    $('saveWired').addEventListener('click', safe(saveWired));
    $('testWired').addEventListener('click', safe(testWired));
    $('saveWireless').addEventListener('click', safe(saveWireless));
    $('cfg_deviceId').addEventListener('change', () => { const id = $('cfg_deviceId').value.trim(); $('cfg_rxTopic').value = `ota/stm32g0b1/${id}/rx`; $('cfg_statusTopic').value = `ota/stm32g0b1/${id}/status`; });
    $('clearConsole').addEventListener('click', () => { $('console').textContent = 'Console cleared.'; });
    document.addEventListener('tb:mqtt-log', e => { if (!String(e.detail).startsWith('[DEVICE ')) log(`wireless: ${e.detail}`); });   // device messages: printed as RX by terminal.js
    if ('serial' in navigator) { navigator.serial.addEventListener('connect', refreshPorts); navigator.serial.addEventListener('disconnect', refreshPorts); }
    else log('This browser has no Web Serial: wired needs Chrome or Edge on localhost/HTTPS.');
    refreshPorts(); loadWireless();
  });
})();
