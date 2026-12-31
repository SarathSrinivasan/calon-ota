/* Dashboard: link cards and last transfer. The wireless connect buttons are
 * handled by wireless.js; this file only fills in the information. */
document.addEventListener('DOMContentLoaded', () => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hex4 = n => (n ?? 0).toString(16).toUpperCase().padStart(4, '0');
  const c = TBSettings.load();

  // wired
  if (c.serialVendorId != null) {
    $('cardWired').textContent = 'USB serial adapter';
    $('cardWiredSub').textContent = `VID ${hex4(c.serialVendorId)} · PID ${hex4(c.serialProductId)} · ${c.serialBaud || 115200} baud`;
  }
  // bluetooth
  if (c.btName) { $('cardBt').textContent = c.btName; $('cardBtSub').textContent = 'Chosen on this PC · pair again after reload'; }
  // wireless
  $('cardWireless').textContent = `${String(c.scheme || 'wss').toUpperCase()} · ${c.host}`;
  const path = (c.path || '/mqtt').startsWith('/') ? c.path || '/mqtt' : '/' + c.path;
  $('mqttUrlPreview').textContent = `${c.scheme}://${c.host}:${c.port}${path}`;
  $('topicPreview').innerHTML = `<code>${esc(c.rxTopic)}</code><code>${esc(c.statusTopic)}</code>`;
  document.addEventListener('tb:mqtt-state', e => {
    $('cardWirelessSub').textContent = e.detail.connected ? 'Connected' : 'Offline';
    $('cardWirelessSub').className = e.detail.connected ? 'good' : '';
  });

  // last transfer
  const last = window.TBHistory?.read?.()[0];
  if (last) {
    const r = String(last.result || '').toUpperCase();
    $('cardLast').textContent = `${last.target || last.method || 'Transfer'} · ${r}`;
    $('cardLast').className = r === 'SUCCESS' ? 'good' : (r === 'CANCELLED' ? '' : 'bad');
    $('cardLastSub').textContent = `${new Date(last.completedAt).toLocaleString()}${last.toVersion ? ' · v' + last.toVersion : ''}`;
  }
});
