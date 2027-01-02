/* Wireless firmware update: the browser reaches the board's cellular modem
 * through the broker. The device acknowledges every block.
 *   PC -> device : HELLO,<key>   BEGIN,<bytes>,<crc32>,<key>   DATA,<offset>,<hex>   END
 *   device -> PC : OTA_READY,<version>  OTA_DENIED  BEGIN_OK  ACK,<next offset>
 *                  OTA_SUCCESS  OTA_FAILED,<reason>
 * The target bootloader validates the image layout; the browser only checks
 * that the file can contain a Cortex-M vector table. */
(() => {
  const $ = id => document.getElementById(id);
  const CHUNK = 512;
  const KEY_STORE = 'tb.otaKey';
  let busy = false, ready = false, deviceVersion = '';

  // commands go to the device's exact topic: the profile publish topic, or
  // calon/<device id>/ota/rx when the profile topic has a wildcard
  function otaTopic() {
    const c = TBSettings.load();
    const t = String(c.rxTopic || '');
    return (t && !/[+#]/.test(t)) ? t : `calon/${c.deviceId}/ota/rx`;
  }
  const otaKey = () => String($('otaKey')?.value || '').trim();
  const publish = p => TBMQTT.publish(p, otaTopic());
  const isFail = v => v.startsWith('OTA_FAILED') || v === 'OTA_DENIED';

  // ---------- transfer history ----------
  const audit = {};
  function auditBegin(file, bytes, crc) {
    audit.cur = { at: Date.now(), file: file.name, bytes: bytes.length, crc: `0x${crc.toString(16).toUpperCase().padStart(8, '0')}` };
  }
  function auditEnd(result, evidence) {
    const a = audit.cur; if (!a) return;
    window.TBHistory?.record({
      method: 'Wireless', target: 'Master', deviceId: TBSettings.load().deviceId, fileName: a.file, bytes: a.bytes, crc32: a.crc,
      toVersion: audit.version || '', duration: `${((Date.now() - a.at) / 1000).toFixed(1)} s`,
      startedAt: new Date(a.at).toISOString(), result, evidence
    });
    delete audit.cur;
  }

  const wait = ms => new Promise(r => setTimeout(r, ms));
  function crc32(b) { let c = 0xffffffff; for (const x of b) { c ^= x; for (let i = 0; i < 8; i++) c = (c & 1) ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return (c ^ 0xffffffff) >>> 0; }
  const state = s => { if ($('transferState')) $('transferState').textContent = s; };
  const progress = (n, label) => { if ($('progress')) $('progress').value = n; if ($('progressText')) $('progressText').textContent = label || `${n}%`; };

  function validate(b) {
    // A raw .bin does not say which MCU it is for. Only reject a file that
    // cannot contain the two mandatory vector words; the device decides the rest.
    if (b.length < 8) throw Error(`The file is too small to contain a vector table (${b.length} bytes).`);
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const sp = v.getUint32(0, true), rv = v.getUint32(4, true);
    const h = n => `0x${n.toString(16).toUpperCase().padStart(8, '0')}`;
    if ($('mqttVectorInfo')) $('mqttVectorInfo').textContent = `Vector preview: initial stack ${h(sp)}, reset vector ${h(rv)}. The device checks the final layout.`;
    // optional version block (0x200): shown in the history
    audit.version = '';
    if (b.length >= 0x210 && v.getUint32(0x200, true) === 0x4E495746) {
      const ver = v.getUint32(0x204, true);
      audit.version = `${(ver >>> 24) & 255}.${(ver >>> 16) & 255}.${(ver >>> 8) & 255}.${ver & 255}`;
    }
    return crc32(b);
  }

  function setReady(on) {
    ready = !!on;
    const b = $('startMqttOta'), s = $('mqttReadyState');
    if (s) { s.textContent = on ? `Device ready${deviceVersion ? ' · firmware ' + deviceVersion : ''} · update enabled` : 'Waiting for the device to report ready'; s.className = 'status ' + (on ? 'good' : 'muted'); }
    if (b) {
      const valid = !!$('mqttBinFile')?.dataset.valid;
      b.disabled = !on || !valid || !window.TBMQTT?.isConnected?.() || busy;
      b.classList.toggle('ready-highlight', on && !b.disabled);
    }
  }

  async function loadBin() {
    const input = $('mqttBinFile'), info = $('mqttFileInfo'), button = $('startMqttOta');
    const file = input?.files?.[0];
    if (!file) {
      if (info) info.textContent = 'No firmware file selected.';
      if (input) delete input.dataset.valid;
      if (button) button.disabled = true;
      setReady(false); return;
    }
    try {
      const b = new Uint8Array(await file.arrayBuffer()), c = validate(b);
      input.dataset.valid = '1';
      if (info) info.textContent = `${file.name} · ${b.length.toLocaleString()} bytes · CRC32 0x${c.toString(16).toUpperCase().padStart(8, '0')} · the device validates the final image`;
      setReady(ready);
      TBLog.write(`Firmware file checked: ${file.name}, ${b.length} bytes.`);
    } catch (e) {
      if (input) delete input.dataset.valid;
      if (info) info.textContent = `INVALID FILE: ${e.message}`;
      if (button) button.disabled = true;
      setReady(false);
      TBLog.write(`Firmware file rejected: ${e.message}`);
    }
  }

  async function sendWithAck(payload, predicate, timeout = 15000, retries = 4) {
    for (let a = 1; a <= retries; a++) {
      TBMQTT.drain();
      await publish(payload);
      try {
        const result = await TBMQTT.waitFor(v => isFail(v) || predicate(v), timeout);
        if (result === 'OTA_DENIED') throw Object.assign(Error('The device refused the update key.'), { final: true });
        if (result.startsWith('OTA_FAILED')) throw Object.assign(Error('The device reported a failed update: ' + (result.split(',')[1] || 'unknown')), { final: true });
        return result;
      } catch (e) {
        if (e.final || a === retries) throw e;
        TBLog.write(`No acknowledgement; retry ${a + 1}/${retries}.`);
      }
    }
  }

  async function startUpdate() {
    if (busy) return;
    if (!window.TBMQTT?.isConnected?.()) throw Error('The wireless link is not connected.');
    if (!ready) throw Error('Waiting for the device to report ready.');
    const f = $('mqttBinFile').files[0];
    if (!f || !$('mqttBinFile').dataset.valid) throw Error('Select a valid firmware file.');
    busy = true; setReady(false); progress(0); state('Starting…');
    try {
      const bytes = new Uint8Array(await f.arrayBuffer()), crc = validate(bytes), crcHex = crc.toString(16).toUpperCase().padStart(8, '0');
      auditBegin(f, bytes, crc);
      TBLog.write(`Wireless update started: ${bytes.length} bytes, CRC32 0x${crcHex}.`);
      await sendWithAck(`BEGIN,${bytes.length},${crcHex},${otaKey()}`, v => v === 'BEGIN_OK', 20000, 3);
      let offset = 0;
      while (offset < bytes.length) {
        const chunk = bytes.slice(offset, Math.min(offset + CHUNK, bytes.length)), next = offset + chunk.length;
        const hex = Array.from(chunk, x => x.toString(16).padStart(2, '0')).join('').toUpperCase();
        state(`Sending ${Math.floor(next / bytes.length * 100)}%`);
        await sendWithAck(`DATA,${offset},${hex}`, v => v === `ACK,${next}`, 15000, 3);
        offset = next;
        progress(Math.floor(offset / bytes.length * 100), `${Math.floor(offset / bytes.length * 100)}% · ${offset}/${bytes.length} bytes`);
      }
      state('Waiting for the final check in the device…');
      await sendWithAck('END', v => v === 'OTA_SUCCESS', 25000, 3);
      state('Done · the device restarts and installs the image');
      progress(100, '100% · confirmed by the device');
      TBLog.write('The device confirmed the new firmware (staged and validated). It restarts now; the bootloader installs it. The new version appears here when the device reports ready again (after its first heartbeat).');
      deviceVersion = ''; ready = false;
      auditEnd('SUCCESS', 'Device confirmed the image (staging validation)');
    } catch (e) {
      state('Update failed');
      TBLog.write('Wireless update ERROR: ' + e.message);
      auditEnd('FAILED', e.message);
      throw e;
    } finally { busy = false; setReady(ready); }
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('mqttBinFile')?.addEventListener('change', loadBin);
    $('startMqttOta')?.addEventListener('click', () => startUpdate().catch(e => tbToast(e.message)));
    $('mqttConnect')?.addEventListener('click', () => setTimeout(() => setReady(ready), 500));
    $('mqttDisconnect')?.addEventListener('click', () => setReady(false));
    document.addEventListener('tb:mqtt-state', e => { if (!e.detail.connected) setReady(false); else setReady(ready); });
    document.addEventListener('tb:mqtt-message', e => {
      const v = String(e.detail.value || '').trim();
      if (v.startsWith('OTA_READY')) {
        const ver = v.split(',')[1] || '';
        const first = !ready || ver !== deviceVersion;
        deviceVersion = ver;
        if (busy) return;
        setReady(true); state('Device ready · update enabled');
        if (first) TBLog.write(`The device reported ready${ver ? ' (firmware ' + ver + ')' : ''}. The update button is enabled.`);
      }
      else if (v.startsWith('OTA_ERASING')) { state(`Device erasing ${v.split(',')[1] || ''} flash pages…`); TBLog.write('The device got BEGIN and is erasing its update area.'); }
      else if (v === 'OTA_DENIED' && !busy) { setReady(false); state('The device refused the update key'); TBLog.write('The device refused the update key. Enter the key set in the firmware (EMQX_OTA_KEY).'); }
      else if (v.startsWith('OTA_FAILED') && !busy) { setReady(false); state('The device reported a failed update'); }
    });

    // update key: kept in this browser only
    const keyInput = $('otaKey');
    if (keyInput) {
      keyInput.value = localStorage.getItem(KEY_STORE) || '';
      keyInput.addEventListener('change', () => { localStorage.setItem(KEY_STORE, otaKey()); setReady(false); });
    }
    // ask the device to report ready (it answers only with the right key)
    setInterval(() => {
      if (busy || ready || !otaKey() || !window.TBMQTT?.isConnected?.()) return;
      publish(`HELLO,${otaKey()}`).catch(e => TBLog.write('Wireless update: ' + e.message));
    }, 3000);
    setReady(false);
  });
})();
