/* Connectivity page: "Send message" terminals (Docklight-style) for the three
 * links: Wired (USB-serial adapter), Bluetooth and Wireless.
 *  - ASCII or HEX input, selectable line ending
 *  - optional repeat every N ms
 *  - received data shown as text lines or HEX
 *  - quick-send buttons saved in this browser
 * Everything is written to the page console (#console). */
(() => {
  const $ = id => document.getElementById(id);
  const EOL = { none: '', lf: '\n', crlf: '\r\n', cr: '\r' };
  const QKEY = 'testingBootloader.quickSend.v1';
  const enc = new TextEncoder();

  const hexOf = bytes => [...bytes].map(b => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
  const visible = s => s.replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\t/g, '\\t');
  function parseHex(text) {
    const clean = text.replace(/0x/gi, '').replace(/[\s,;:-]+/g, '');
    if (!clean) throw Error('Type some HEX bytes, e.g. 56 45 52 3F');
    if (!/^[0-9a-f]+$/i.test(clean)) throw Error('HEX may contain only 0-9, A-F and spaces.');
    if (clean.length % 2) throw Error('HEX needs two digits per byte.');
    return Uint8Array.from(clean.match(/../g), h => parseInt(h, 16));
  }
  function build(text, fmt, eol) {
    const tail = enc.encode(EOL[eol] || '');
    const body = fmt === 'hex' ? parseHex(text) : enc.encode(text);
    if (!body.length && !tail.length) throw Error('Nothing to send.');
    const out = new Uint8Array(body.length + tail.length); out.set(body); out.set(tail, body.length);
    return out;
  }
  function write(dir, text) {
    const el = $('console'); if (!el) return;
    el.textContent += `\n[${new Date().toLocaleTimeString()}] ${dir} ${text}`;
    el.scrollTop = el.scrollHeight;
  }

  // ---------- quick-send storage ----------
  const DEFAULT_QUICK = {
    w: [
      { label: 'Version', text: 'VER?', fmt: 'ascii', eol: 'none' },
      { label: 'Wake bootloader', text: 'BOOT_MODE_ACTIVATE', fmt: 'ascii', eol: 'lf' },
      { label: 'Run application', text: 'GOAP', fmt: 'ascii', eol: 'none' }
    ],
    m: []
  };
  DEFAULT_QUICK.b = DEFAULT_QUICK.w;
  const loadQuick = () => { try { return { ...DEFAULT_QUICK, ...JSON.parse(localStorage.getItem(QKEY) || '{}') }; } catch { return { ...DEFAULT_QUICK }; } };
  const saveQuick = q => localStorage.setItem(QKEY, JSON.stringify(q));

  // ---------- one terminal ----------
  function terminal(p, link) {
    let timer = null;
    const ui = id => $(p + id);

    function setState(open) {
      const b = ui('TermState');
      b.textContent = open ? link.openText : link.closedText;
      b.className = 'badge ' + (open ? 'good' : '');
      ui('TermOpen').disabled = open;
      ui('TermClose').disabled = !open;
      ui('TermSend').disabled = !open;
      if (!open) stopRepeat();
    }
    function stopRepeat() { if (timer) { clearInterval(timer); timer = null; } ui('TermRepeat').checked = false; ui('TermSend').textContent = link.sendText; }

    async function sendOnce(text = ui('TermInput').value, fmt = ui('TermFmt').value, eol = ui('TermEol').value) {
      const data = build(text, fmt, eol);
      await link.send(data);
      if (ui('TermEcho').checked) write('TX ›', fmt === 'hex' || ui('TermHex').checked ? hexOf(data) : visible(new TextDecoder().decode(data)));
    }
    const fail = e => { write('!!', e.message); window.tbToast?.(e.message); };

    async function send() {
      try {
        if (timer) { stopRepeat(); return; }
        await sendOnce();
        if (ui('TermRepeat').checked) {
          const every = Math.max(Number(ui('TermEvery').min) || 50, Number(ui('TermEvery').value) || 1000);
          const snap = [ui('TermInput').value, ui('TermFmt').value, ui('TermEol').value];
          ui('TermSend').textContent = 'Stop';
          timer = setInterval(() => sendOnce(...snap).catch(e => { stopRepeat(); fail(e); }), every);
        }
      } catch (e) { fail(e); }
    }

    function renderQuick() {
      const list = ui('Quick'), q = loadQuick()[p] || [];
      list.innerHTML = q.length ? '' : '<span class="hint">No saved commands. Type one above and press “Save current”.</span>';
      q.forEach((c, i) => {
        const chip = document.createElement('span'); chip.className = 'quick-chip';
        const go = document.createElement('button'); go.type = 'button'; go.className = 'quick-send';
        go.title = `${c.fmt.toUpperCase()} · ${c.text}${c.eol !== 'none' ? ' + ' + c.eol.toUpperCase() : ''}`;
        go.textContent = c.label;
        go.onclick = () => { if (!link.isOpen()) return fail(Error(link.closedText + '.')); sendOnce(c.text, c.fmt, c.eol).catch(fail); };
        const x = document.createElement('button'); x.type = 'button'; x.className = 'quick-del'; x.title = 'Remove'; x.textContent = '×';
        x.onclick = () => { const all = loadQuick(); all[p] = (all[p] || []).filter((_, j) => j !== i); saveQuick(all); renderQuick(); };
        chip.append(go, x); list.appendChild(chip);
      });
    }
    function addQuick() {
      const text = ui('TermInput').value;
      if (!text.trim()) return fail(Error('Type a command first.'));
      try { build(text, ui('TermFmt').value, ui('TermEol').value); } catch (e) { return fail(e); }
      const label = (prompt('Button name', text.slice(0, 24)) || '').trim();
      if (!label) return;
      const all = loadQuick(); all[p] = [...(all[p] || []), { label: label.slice(0, 32), text, fmt: ui('TermFmt').value, eol: ui('TermEol').value }];
      saveQuick(all); renderQuick();
    }

    ui('TermSend').addEventListener('click', send);
    ui('TermInput').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); send(); } });
    ui('TermOpen').addEventListener('click', () => link.open().catch(fail));
    ui('TermClose').addEventListener('click', () => { stopRepeat(); Promise.resolve(link.close()).catch(fail); });
    ui('QuickAdd').addEventListener('click', addQuick);
    link.onState(setState);
    link.onRx(data => write('RX ‹', ui('TermHex').checked ? hexOf(typeof data === 'string' ? enc.encode(data) : data) : (typeof data === 'string' ? data : visible(new TextDecoder().decode(data)))));
    renderQuick(); setState(link.isOpen());
    return { hexOn: () => ui('TermHex').checked };
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (!$('wTermSend') || !window.TBSerial) return;

    // ----- wired and bluetooth: the same byte link, two modes -----
    const mine = m => TBSerial.getMode() === m;
    const byteLinkTerminal = (prefix, m, texts, beforeOpen) => {
      let t;
      t = terminal(prefix, {
        ...texts,
        isOpen: () => TBSerial.isOpen() && mine(m),
        async open() {
          TBSerial.setMode(m);
          beforeOpen?.();
          await TBSerial.connect();
          write('--', `${texts.openedText} · ${TBSerial.savedLabel()}`);
        },
        async close() { await TBSerial.close(); write('--', texts.closedText); },
        send: data => TBSerial.write(data),
        onState: f => TBSerial.onState(() => f(TBSerial.isOpen() && mine(m))),
        onRx: f => {
          // text lines normally; raw chunks when "Received as HEX" is ticked
          TBSerial.onLine(l => { if (mine(m) && !t?.hexOn()) f(l); });
          TBSerial.onBytes(b => { if (mine(m) && t?.hexOn()) f(b); });
        }
      });
      return t;
    };
    byteLinkTerminal('w', 'wired', { openText: 'Port open', closedText: 'Port closed', openedText: 'Port opened', sendText: 'Send' }, () => {
      const sel = $('portSelect');
      if (sel && sel.value !== '') $('saveWired')?.click();          // use the port shown in the list
    });
    if ($('bTermSend')) byteLinkTerminal('b', 'bluetooth', { openText: 'Bluetooth connected', closedText: 'Bluetooth disconnected', openedText: 'Bluetooth connected', sendText: 'Send' });

    // ----- wireless -----
    const topic = () => { const t = TBSettings.load().rxTopic || '—'; $('mTermTopic').textContent = t; };
    topic(); $('saveWireless')?.addEventListener('click', () => setTimeout(topic, 0));
    terminal('m', {
      openText: 'Broker connected', closedText: 'Broker not connected', sendText: 'Publish',
      isOpen: () => !!window.TBMQTT?.isConnected(),
      async open() { if (!window.TBMQTT) throw Error('The wireless library is not loaded.'); await TBMQTT.connect(); },
      close: () => window.TBMQTT?.disconnect(),
      async send(data) {
        // plain text goes out as a string; anything with non-printable bytes as binary
        const printable = data.every(b => b === 9 || b === 10 || b === 13 || (b >= 32 && b < 127));
        await TBMQTT.publish(printable ? new TextDecoder().decode(data) : data);
      },
      onState: f => document.addEventListener('tb:mqtt-state', () => f(!!window.TBMQTT?.isConnected())),
      onRx: f => document.addEventListener('tb:mqtt-message', e => f(e.detail.value))
    });
  });
})();
