/* Transfer history: stored in this browser (localStorage), written by the
 * Firmware OTA pages through TBHistory.record(), shown on history.html. */
(() => {
  const KEY = 'testingBootloader.transferHistory.v1';
  const read = () => { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; } };
  const record = item => {
    const rows = read();
    rows.unshift({ id: `OTA-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`, ...item, completedAt: new Date().toISOString() });
    localStorage.setItem(KEY, JSON.stringify(rows.slice(0, 2000)));
    document.dispatchEvent(new CustomEvent('tb:history-updated'));
  };
  window.TBHistory = { read, record };

  document.addEventListener('DOMContentLoaded', () => {
    const body = document.getElementById('historyRows'); if (!body) return;
    const $ = id => document.getElementById(id);
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const methodName = m => /wireless|mqtt/i.test(m || '') ? 'Wireless' : /blue/i.test(m || '') ? 'Bluetooth' : /wired|serial/i.test(m || '') ? 'Wired' : (m || '');
    const clean = v => String(v ?? '').replace(/MQTT/gi, 'wireless').replace(/USART\d?|UART\d?/gi, 'serial port');
    const dash = v => (v === undefined || v === null || v === '') ? '—' : v;
    const target = r => r.target || (/slave/i.test(r.evidence || '') ? 'Slave' : (/master/i.test(r.evidence || '') ? 'Master' : '—'));
    const resultOf = r => String(r.result || '').toUpperCase();
    const badge = r => { const v = resultOf(r); const c = v === 'SUCCESS' ? 'good' : v === 'CANCELLED' ? 'warn' : 'bad'; return `<span class="badge ${c}">${esc(v || '—')}</span>`; };
    const when = iso => { const d = new Date(iso); return isNaN(d) ? '—' : `<b>${d.toLocaleDateString()}</b><small>${d.toLocaleTimeString()}</small>`; };
    const perSlave = s => String(s || '').split(' · ').filter(Boolean).map(x => { const [a, v] = x.split(': '); return `<span class="ps ${v === 'OK' ? 'ok' : 'fail'}" title="Slave ${esc(a)}: ${esc(v)}">${esc(a)}${v === 'OK' ? '' : ' ✖'}</span>`; }).join('');

    function filtered() {
      const q = ($('hSearch')?.value || '').trim().toLowerCase(), res = $('hResult')?.value || '', tg = $('hTarget')?.value || '';
      return read().filter(r => (!res || resultOf(r) === res) && (!tg || target(r) === tg) &&
        (!q || JSON.stringify(r).toLowerCase().includes(q)));
    }
    function summary(all) {
      const ok = all.filter(r => resultOf(r) === 'SUCCESS').length, bad = all.length - ok;
      $('hTotal').textContent = all.length; $('hOk').textContent = ok; $('hFail').textContent = bad;
      $('hRate').textContent = all.length ? `${Math.round(ok * 100 / all.length)} % success` : '—';
      const lf = all.find(r => resultOf(r) !== 'SUCCESS'); $('hLastFail').textContent = lf ? new Date(lf.completedAt).toLocaleString() : 'none';
      const l = all[0]; $('hLast').textContent = l ? resultOf(l) : '—';
      $('hLastWhat').textContent = l ? `${target(l)} · ${new Date(l.completedAt).toLocaleString()}` : 'no transfers yet';
      $('hLast').className = l ? (resultOf(l) === 'SUCCESS' ? 'good' : 'bad') : '';
    }
    function render() {
      const all = read(); summary(all);
      const rows = filtered();
      body.innerHTML = rows.length ? rows.map(r => {
        const t = target(r);
        const slaves = t === 'Slave' && r.slaves ? `<small>slave ${esc(r.slaves)}</small>` : '';
        const verCell = r.fromVersion || r.toVersion
          ? `<span class="ver-from" title="${esc(r.fromVersion)}">${esc(dash(t === 'Slave' ? (r.fromVersion || '').split(' · ').map(x => x.split(': ')[1]).filter((v, i, a) => a.indexOf(v) === i).join(', ') : r.fromVersion))}</span><span class="ver-arrow">→</span><b>${esc(dash(r.toVersion))}</b>`
          : '—';
        return `<tr class="r-${resultOf(r).toLowerCase()}">
          <td>${when(r.completedAt)}</td>
          <td><span class="tchip t-${t.toLowerCase()}">${esc(t)}</span>${slaves}<small>${esc(methodName(r.method))}</small></td>
          <td class="ver-cell">${verCell}</td>
          <td class="file-cell"><b title="${esc(r.fileName)}">${esc(dash(r.fileName))}</b><small title="${esc(r.link)}">${esc(r.link || r.deviceId || '')}</small></td>
          <td class="mono">${r.bytes ? Number(r.bytes).toLocaleString() + ' B' : '—'}<small>${esc(dash(r.crc32))}</small></td>
          <td class="mono">${esc(dash(r.duration))}</td>
          <td>${badge(r)}</td>
          <td class="det-cell">${r.perSlave ? `<div class="ps-row">${perSlave(r.perSlave)}</div>` : ''}<span title="${esc(clean(r.evidence))}">${esc(dash(clean(r.evidence)))}</span></td></tr>`;
      }).join('') : `<tr><td colspan="8" class="empty-row">${read().length ? 'No record matches the filter.' : 'No transfer records yet. Completed, failed and cancelled flash attempts appear here.'}</td></tr>`;
    }
    render();
    document.addEventListener('tb:history-updated', render);
    ['hSearch', 'hResult', 'hTarget'].forEach(id => $(id)?.addEventListener('input', render));

    $('exportHistory')?.addEventListener('click', () => {
      const rows = read();
      const headers = ['Record ID', 'Started', 'Completed', 'Method', 'Link', 'Device ID', 'Target', 'Slaves', 'Version before', 'Version after', 'Per-slave result', 'Firmware file', 'Bytes', 'CRC32', 'Duration', 'Result', 'Details'];
      const data = rows.map(r => [r.id, r.startedAt, r.completedAt, methodName(r.method), r.link, r.deviceId, target(r), r.slaves, r.fromVersion, r.toVersion, r.perSlave, r.fileName, r.bytes, r.crc32, r.duration, r.result, clean(r.evidence)]);
      const stamp = new Date().toISOString().slice(0, 10);
      if (window.XLSX) {
        const ws = XLSX.utils.aoa_to_sheet([headers, ...data]);
        ws['!cols'] = headers.map((h, i) => ({ wch: Math.min(48, Math.max(h.length, ...data.map(d => String(d[i] ?? '').length)) + 2) }));
        const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'OTA History'); XLSX.writeFile(wb, `OTA_transfer_history_${stamp}.xlsx`);
      } else {
        const csv = [headers, ...data].map(row => row.map(v => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(',')).join('\r\n');
        const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }), a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = `OTA_transfer_history_${stamp}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      }
    });
    $('clearHistory')?.addEventListener('click', () => { if (confirm('Delete all locally stored transfer history?')) { localStorage.removeItem(KEY); render(); } });
  });
})();
