(() => {
 /* Heartbeat monitor over Wired (USB serial), Bluetooth or Wireless (MQTT).
  * Read only: nothing is sent to the device. Own settings key and its own MQTT
  * client, so the firmware-update pages and their settings are not touched.
  * Wired / Bluetooth use the shared link in serial.js (same as the other pages). */
 const KEY='testingBootloader.heartbeat.v1';
 const PRESETS={
  hivemq:{scheme:'wss',host:'broker.hivemq.com',port:'8884',path:'/mqtt'},
  emqx:{scheme:'wss',host:'broker.emqx.io',port:'8084',path:'/mqtt'}
 };
 /* lineFilter: on wired / Bluetooth the master also prints its debug (TX REQ,
  * AT commands, ...). Only lines containing this text are heartbeats.
  * The firmware heartbeat packet is "CALON$01,date,time,<station id>,...#". */
 const defaults={mode:'wireless',preset:'hivemq',...PRESETS.hivemq,username:'',password:'',topic:'telemetry/bms/raw',offlineAfter:30,hex:false,baud:'115200',lineFilter:'CALON$',more:false};
 const MODES={wired:'WIRED',bluetooth:'BLUETOOTH',wireless:'WIRELESS'};
 const $=id=>document.getElementById(id);
 const load=()=>{try{return {...defaults,...JSON.parse(localStorage.getItem(KEY)||'{}')}}catch{return {...defaults}}};
 const save=s=>{try{localStorage.setItem(KEY,JSON.stringify(s))}catch{}};
 let cfg=load(), client=null, connected=false, total=0, lastAt=0;
 let link=null;                     // null | 'wireless' | 'wired' | 'bluetooth' (what this page opened)
 let source='';                     // name shown in the table for wired / Bluetooth data
 let ports=[], btList=[];
 const devices=new Map();           // source/topic -> record
 const MAX_LOG=400;
 const enc=new TextEncoder();

 const urlOf=c=>{let p=c.path||'';if(p&&!p.startsWith('/'))p='/'+p;return `${c.scheme}://${c.host}:${c.port}${p}`};
 /* A browser can only use the broker's WebSocket listener. 1883 / 8883 are the
  * plain MQTT ports the modem uses; they never answer a browser. */
 function portProblem(c){
  const p=String(c.port||'').trim();
  if(p==='1883')return 'Port 1883 is the plain MQTT port (used by the modem). A browser cannot connect to it. Use the broker\'s WebSocket port, for example 8083 (WS) or 8084 / 8884 / 443 (WSS). Ask the broker admin which one is enabled.';
  if(p==='8883')return 'Port 8883 is MQTT over TLS (used by devices). A browser cannot connect to it. Use the broker\'s secure WebSocket port, for example 8084, 8884 or 443.';
  return '';
 }
 const stamp=()=>new Date().toLocaleTimeString();
 /* same as every other console: [time] message. The size limit, Stop, Copy,
  * Record, Save log and Clear come from common.js (shared by all consoles). */
 const log=t=>{const el=$('hbLog');if(!el)return;el.textContent+=`\n[${stamp()}] ${t}`;el.scrollTop=el.scrollHeight};
 const toast=m=>window.tbToast?.(m);

 function setStatus(text,ok){
  connected=!!ok;
  const s=$('hbStatus');if(s){s.textContent=text;s.className='status '+(ok?'good':'muted')}
  const h=$('hbHeaderStatus');if(h)h.textContent=`Heartbeat · ${(link||cfg.mode)} · ${text.toLowerCase()}`;
  const d=$('hbDot');if(d)d.className='dot '+(ok?'good':'');
  const busy=!!(client||link);
  $('hbConnect').disabled=busy;$('hbDisconnect').disabled=!busy;
  for(const id of ['hbWPort','hbBaud','hbAddPort','hbBtDev','hbBtChoose'])if($(id))$(id).disabled=busy;
 }
 function sideText(){
  const e=$('sideBroker');if(!e)return;
  if(cfg.mode==='wired'){const p=ports[Number($('hbWPort').value)];e.textContent=p?`Wired · ${TBSerial.label(p.getInfo?.())}`:'Wired · no port'}
  else if(cfg.mode==='bluetooth')e.textContent=`Bluetooth · ${btName()||'no device'}`;
  else e.textContent=cfg.host?`${cfg.host}:${cfg.port}`:'not configured';
 }

 /* ---- mode tabs ---- */
 function showMode(m){
  if(!MODES[m])m='wireless';
  if(link&&link!==m){toast('Disconnect first, then change the link.');return}
  cfg.mode=m;save(cfg);
  document.querySelectorAll('[data-hbmode]').forEach(b=>b.classList.toggle('active',b.dataset.hbmode===m));
  $('hbPaneWired').hidden=m!=='wired';$('hbPaneBt').hidden=m!=='bluetooth';$('hbPaneWireless').hidden=m!=='wireless';
  /* ⋮ settings that belong to this link */
  $('hbMoreWired').hidden=m!=='wired';$('hbMoreWireless').hidden=m!=='wireless';$('hbFilterField').hidden=m==='wireless';
  $('hbModeTag').textContent=MODES[m];
  $('hbModeHint').textContent=m==='wired'?'Pick a saved port, press Connect. ⋮ = more settings.'
   :m==='bluetooth'?'Pick a saved Bluetooth device, press Connect. ⋮ = more settings.'
   :'Pick a saved device, press Connect. ⋮ = broker and more settings.';
  if(m==='wired')refreshPorts();if(m==='bluetooth')refreshBt();
  sideText();setStatus(connected?'Connected':'Not connected',connected);
 }

 /* ---- wired: saved ports ---- */
 async function refreshPorts(){
  const sel=$('hbWPort');if(!sel||!window.TBSerial)return;
  const c=TBSettings.load();
  try{ports=await TBSerial.grantedPorts()}catch{ports=[]}
  sel.textContent='';
  if(!ports.length){const o=document.createElement('option');o.value='';o.textContent='No port allowed yet — press “Add port”';sel.appendChild(o)}
  ports.forEach((p,i)=>{const q=p.getInfo?.()||{};const o=document.createElement('option');o.value=String(i);
   const isSaved=q.usbVendorId===c.serialVendorId&&q.usbProductId===c.serialProductId;
   o.textContent=`${TBSerial.label(q)} · port ${i+1}${isSaved?'  (saved)':''}`;o.selected=isSaved;sel.appendChild(o)});
  $('hbBaud').value=String(cfg.baud||c.serialBaud||115200);
  sideText();
 }
 async function addPort(){
  try{await TBSerial.authorize($('hbBaud').value);await refreshPorts();log('Port added.')}
  catch(e){if(e.name!=='NotFoundError'){log('ERROR: '+e.message);toast(e.message)}}
 }

 /* ---- bluetooth: saved devices ---- */
 const btName=()=>{const v=$('hbBtDev')?.value;if(v&&v!=='last'&&btList[Number(v)])return btList[Number(v)].name||'Bluetooth device';return TBSerial?.bluetoothName?.()||''};
 async function refreshBt(){
  const sel=$('hbBtDev');if(!sel||!window.TBSerial)return;
  btList=[];
  if(navigator.bluetooth?.getDevices){try{btList=await navigator.bluetooth.getDevices()}catch{btList=[]}}
  const last=TBSerial.bluetoothName();
  sel.textContent='';
  btList.forEach((d,i)=>{const o=document.createElement('option');o.value=String(i);o.textContent=(d.name||'Bluetooth device')+(d.name&&d.name===last?'  (saved)':'');o.selected=!!(d.name&&d.name===last);sel.appendChild(o)});
  if(!btList.length){const o=document.createElement('option');o.value='last';
   o.textContent=last?`${last}  (saved — the browser asks to confirm it on Connect)`:'No device chosen yet — press “Choose new device”';sel.appendChild(o)}
  $('hbBtHint').textContent=navigator.bluetooth?.getDevices
   ?'Devices this browser remembers. “Choose new device” opens the browser’s Bluetooth list.'
   :'This browser cannot list remembered devices, so it asks you to pick the module when you press Connect.';
  sideText();
 }
 async function chooseBt(){
  try{TBSerial.setMode('bluetooth');const n=await TBSerial.chooseBluetooth();await refreshBt();
   const i=btList.findIndex(d=>d===TBSerial.currentBluetoothDevice?.()||d.name===n);if(i>=0)$('hbBtDev').value=String(i);
   log(`Bluetooth device chosen: ${n}`);sideText()}
  catch(e){log('ERROR: '+e.message);toast(e.message)}
 }

 /* ---- wireless form <-> settings ---- */
 const FIELDS={hbScheme:'scheme',hbHost:'host',hbPort:'port',hbPath:'path',hbUser:'username',hbPass:'password',hbTopic:'topic'};
 function toForm(){
  $('hbPreset').value=cfg.preset;
  for(const [id,k] of Object.entries(FIELDS))$(id).value=cfg[k]??'';
  $('hbOffline').value=cfg.offlineAfter;$('hbHex').checked=!!cfg.hex;$('hbFilter').value=cfg.lineFilter||'';
  const custom=cfg.preset==='custom';
  for(const id of ['hbScheme','hbHost','hbPort','hbPath'])$(id).disabled=!custom;
  refreshUrl();
 }
 function fromForm(){
  for(const [id,k] of Object.entries(FIELDS))cfg[k]=$(id).value.trim();
  cfg.offlineAfter=Math.max(2,Number($('hbOffline').value)||30);
  cfg.hex=$('hbHex').checked;cfg.lineFilter=$('hbFilter').value;cfg.baud=$('hbBaud').value;
  save(cfg);refreshUrl();
 }
 function refreshUrl(){
  $('hbUrl').textContent=cfg.host?urlOf(cfg):'—';
  const w=$('hbPortWarn');if(w){const m=portProblem(cfg);w.hidden=!m;w.textContent=m||''}
  sideText();
 }

 /* ---- wireless: saved devices (Devices & profiles), read only ---- */
 const DKEY='testingBootloader.devices.v1';
 const savedDevices=()=>{try{const a=JSON.parse(localStorage.getItem(DKEY)||'[]');return Array.isArray(a)?a.filter(d=>d&&d.deviceId&&d.host):[]}catch{return[]}};
 function fillDeviceList(){
  const sel=$('hbDevice');if(!sel)return;
  const keep=cfg.savedDevice||'';sel.length=1;
  for(const d of savedDevices()){const o=document.createElement('option');o.value=d.deviceId;o.textContent=d.name&&d.name!==d.deviceId?`${d.name} · ${d.deviceId}`:d.deviceId;sel.appendChild(o)}
  sel.value=[...sel.options].some(o=>o.value===keep)?keep:'';
 }
 function useDevice(id){
  cfg.savedDevice=id;
  const d=savedDevices().find(x=>x.deviceId===id);
  if(d){Object.assign(cfg,{preset:'custom',scheme:d.scheme||'wss',host:d.host,port:String(d.port||''),path:d.path||'/mqtt',username:d.username||'',password:d.password||'',topic:d.statusTopic||cfg.topic})}
  save(cfg);toForm();
  if(d)log(`Saved device ${id}: ${urlOf(cfg)} · topic ${cfg.topic}`);
 }
 function applyPreset(){
  const p=$('hbPreset').value;cfg.preset=p;
  if(PRESETS[p])Object.assign(cfg,PRESETS[p]);
  save(cfg);toForm();
 }

 /* ---- payload decoding ---- */
 const bytesOf=p=>Uint8Array.from(p);
 const hex=(b,max=96)=>{const n=Math.min(b.length,max);let s='';for(let i=0;i<n;i++)s+=(b[i]<16?'0':'')+b[i].toString(16).toUpperCase()+' ';return s.trim()+(b.length>max?` … (+${b.length-max})`:'')};
 const printable=b=>{if(!b.length)return false;let bad=0;for(const x of b){if(x<9||(x>13&&x<32)||x>126)bad++}return bad/b.length<0.05};
 function flatten(o,pre=''){const out=[];
  if(o&&typeof o==='object'){for(const [k,v] of Object.entries(o)){
    if(v&&typeof v==='object')out.push(...flatten(v,pre+k+'.'));else out.push(`${pre}${k}=${v}`)}}
  return out}
 function describe(b){
  if(!b.length)return {text:'(empty)',id:null};
  if(printable(b)){
   const s=new TextDecoder().decode(b).trim();
   try{const j=JSON.parse(s);
    const id=j&&typeof j==='object'?(j.deviceId||j.device_id||j.id||j.device||null):null;
    return {text:flatten(j).join('  ')||s,id:id!=null?String(id):null}}catch{}
   return {text:s,id:null};
  }
  return {text:hex(b),id:null,binary:true};
 }

 /* ---- receive (all links) ---- */
 /* station id from the firmware packet: CALON$01,ddmmyyyy,hhmmss,SS00000000,... */
 const stationOf=s=>{const m=/CALON\$[^,]*,[^,]*,[^,]*,([A-Za-z0-9_-]{2,20})/.exec(s);return m?m[1]:null};
 /* ---- session: everything received between Connect and Disconnect ----
  * The timer starts when the first data arrives. On Disconnect (or when the
  * port is lost) the whole session is saved as CSV: date, time, ms, source,
  * heartbeat, station, data. */
 const pad2=n=>String(n).padStart(2,'0');
 const datePart=d=>`${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())}`;
 const timePart=d=>`${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
 const msPart=d=>String(d.getMilliseconds()).padStart(3,'0');
 const dur=ms=>{const s=Math.max(0,Math.floor(ms/1000));const h=Math.floor(s/3600);return `${h?h+':':''}${pad2(Math.floor(s/60)%60)}:${pad2(s%60)}`};
 const MAX_ROWS=500000;
 let session=null;                  // {start, first, end, rows:[[Date,source,isHb,data]], mode, saved}
 function sessionStart(m,why){session={start:new Date(),first:null,end:null,rows:[],mode:m,saved:false,lines:0,bytes:0,why:why||'connect'};renderSession()}
 /* nBytes: real size when known (HEX chunks, MQTT payloads); text lines + CR LF otherwise */
 function sessionAdd(src,data,isHb,nBytes){
  if(!session||session.end)return;
  const t=new Date();if(!session.first)session.first=t;
  session.lines++;session.bytes+=nBytes!=null?nBytes:String(data).length+2;      // "Received" card
  if(session.rows.length<MAX_ROWS)session.rows.push([t,src,isHb,data]);
  else if(session.rows.length===MAX_ROWS){session.rows.push([t,src,false,'… session limit reached, later lines are only in the console …'])}
 }
 const sizeText=n=>n<1024?`${n} B`:n<1048576?`${(n/1024).toFixed(1)} KB`:`${(n/1048576).toFixed(2)} MB`;
 function renderSession(){
  const rx=$('cRx'),rb=$('cRxBytes');
  if(rx){rx.textContent=`${(session?session.lines:0).toLocaleString()} lines`;
   rb.textContent=sizeText(session?session.bytes:0)+(session?` · since ${timePart(session.start)}${session.why==='clear'?' (Clear)':''}`:'')}
  const e=$('cSession');if(!e)return;
  if(!session){e.textContent='—';return}
  if(!session.first){e.textContent=session.end?'—':'waiting…';return}
  e.textContent=dur((session.end||new Date())-session.first)+(session.end?' (ended)':'');
 }
 async function saveSession(s,auto){
  if(!s||!s.rows.length){toast('Nothing received in this session yet.');return}
  if(!window.TBFiles){toast('common.js did not load.');return}
  const rows=[['date','time','ms','source','heartbeat','station','data'],
   ...s.rows.map(([t,src,hb,d])=>[datePart(t),timePart(t),msPart(t),src,hb?'yes':'',hb?(stationOf(d)||''):'',d])];
  const name=`Heartbeat_${s.mode}_${TBFiles.stamp(s.start)}.csv`;
  try{
   const n=await TBFiles.saveFile(name,['csv'],()=>TBFiles.csvText(rows));
   if(n){s.saved=true;toast(`Session saved: ${n} (${s.rows.length} lines)`);log(`Session saved: ${n} (${s.rows.length} lines, ${s.first?dur((s.end||new Date())-s.first):'00:00'})`)}
   else if(auto)log('Session CSV was not saved (cancelled). Press “Save session CSV” to save it now.');
  }catch(e){toast('Could not save the CSV: '+e.message);log('Could not save the CSV: '+e.message)}
 }
 /* Disconnect only ends the session (timer stops). Nothing is saved
  * automatically: press "Save session CSV" when you want the file. */
 async function sessionEnd(){
  if(!session||session.end)return;
  session.end=new Date();renderSession();
  if(session.rows.length)log(`Session ended: ${session.rows.length} lines. Press “Save session CSV” to save them.`);
 }

 /* live "Last heartbeat" box under the table */
 function showLast(key,text){
  const t=new Date();
  $('hbLastSrc').textContent=key;
  $('hbLastTime').textContent=`${datePart(t)} ${timePart(t)}`;
  $('hbLastData').textContent=text;
  const box=$('hbLastBox');box.classList.remove('hb-flash');void box.offsetWidth;box.classList.add('hb-flash');
 }

 /* silent: the line is already in the console and in the session (wired / Bluetooth) */
 function onMessage(topic,payload,silent){
  const b=bytesOf(payload),d=describe(b),now=Date.now();
  total++;lastAt=now;
  const st=d.binary?null:stationOf(d.text);
  const key=st||(d.id?`${topic} · ${d.id}`:topic);
  let r=devices.get(key);
  if(!r){r={key,count:0,first:now,last:0,intervals:[],size:0,text:''};devices.set(key,r)}
  if(r.last)r.intervals.push(now-r.last);if(r.intervals.length>20)r.intervals.shift();
  r.last=now;r.count++;r.size=b.length;r.text=d.text;
  const shown=cfg.hex||d.binary?hex(b,4000):d.text;
  if(!silent){log(shown);sessionAdd(topic,shown,true,b.length)}      // only time + data
  showLast(key,shown);
  render();
 }
 /* Is this line a heartbeat (Devices table)? The master also prints its debug
  * on the same port (TX REQ, AT commands, SIZE=, CRC OK ...) about 10 lines per
  * second; those must never become a "device". With the field empty, the
  * firmware heartbeat packet CALON$...,<station id>,... is detected by itself. */
 const passes=line=>{const f=(cfg.lineFilter||'').trim();return f?line.includes(f):stationOf(line)!==null};
 function hookSerial(){
  if(!window.TBSerial)return;
  const mine=()=>link==='wired'||link==='bluetooth';
  /* Console: EVERY line from the port, as [time] data (same as the other consoles).
   * Devices table: only the lines that contain the heartbeat text (default CALON$). */
  TBSerial.onLine(l=>{
   if(!mine()||cfg.hex)return;
   log(l);
   const hb=!l.startsWith('[link error]')&&passes(l);
   sessionAdd(source,l,hb);                     // every line goes into the session CSV
   if(hb)onMessage(source,enc.encode(l),true);
  });
  TBSerial.onBytes(b=>{if(mine()&&cfg.hex){const h=hex(b,100000);log(h);const hb=passes(new TextDecoder().decode(b));sessionAdd(source,h,hb,b.length);if(hb)onMessage(source,b,true)}});
  /* port lost (unplugged, Bluetooth dropped): end the session and save it */
  TBSerial.onState(open=>{if(!open&&(link==='wired'||link==='bluetooth')){log(`${link==='wired'?'Wired port':'Bluetooth'} closed`);link=null;setStatus('Disconnected',false);sessionEnd()}});
 }

 /* ---- connect ---- */
 async function connectSerial(m){
  if(!window.TBSerial){toast('The link library did not load (serial.js).');return}
  if(TBSerial.isOpen()){toast('The wired / Bluetooth link is already open in this tab. Close it first.');return}
  fromForm();
  try{
   TBSerial.setMode(m);
   if(m==='wired'){
    const p=ports[Number($('hbWPort').value)];
    if(p)TBSerial.selectSaved($('hbBaud').value,p.getInfo?.());
    else TBSettings.save({...TBSettings.load(),serialBaud:String($('hbBaud').value)});
    source='Wired';
   }else{
    const v=$('hbBtDev').value,dev=v!=='last'?btList[Number(v)]:null;
    if(dev)TBSerial.useBluetoothDevice(dev);
    source='Bluetooth';
   }
   setStatus('Connecting…',false);log(`Connecting ${m==='wired'?'wired port':'Bluetooth'} …`);
   link=m;
   sessionStart(m);
   await TBSerial.connect();
   if(m==='bluetooth')refreshBt();else refreshPorts();
   setStatus('Connected',true);
   log(`Connected (${m==='wired'?TBSerial.wiredLabel():TBSerial.bluetoothLabel()}). Showing every ${cfg.hex?'byte (HEX)':'line'}; heartbeats counted in the table: ${cfg.lineFilter?`lines containing “${cfg.lineFilter}”`:'every line'}.`);
  }catch(e){
   link=null;session=null;renderSession();setStatus('Connection failed',false);log('NOT CONNECTED: '+e.message);toast(e.message);
  }
 }
 function connectWireless(){
  if(typeof mqtt==='undefined'){toast('The wireless library did not load. Check the assets/vendor folder.');return}
  fromForm();
  if(!cfg.host||!cfg.port){toast('Enter the broker host and WebSocket port.');return}
  if(!cfg.topic){toast('Enter the heartbeat topic.');return}
  if(location.protocol==='https:'&&cfg.scheme==='ws'){toast('This page is https, so the broker must use WSS (secure).');return}
  const bad=portProblem(cfg);if(bad){log('NOT CONNECTED: '+bad);toast('Wrong port for a browser, see the console');setStatus('Wrong port',false);return}
  disconnectWireless(true);
  let everUp=false,fails=0;
  const cid='TB_HEARTBEAT_'+Math.random().toString(36).slice(2,9);
  const o={clientId:cid,clean:true,connectTimeout:15000,keepalive:30,reconnectPeriod:3000,protocolVersion:4};
  if(cfg.username)o.username=cfg.username;if(cfg.password)o.password=cfg.password;
  link='wireless';sessionStart('wireless');setStatus('Connecting…',false);log(`Connecting to ${urlOf(cfg)} …`);
  let c;try{c=mqtt.connect(urlOf(cfg),o)}catch(e){link=null;setStatus('Connection failed',false);log('ERROR: '+e.message);return}
  client=c;setStatus('Connecting…',false);
  c.on('connect',()=>{
   everUp=true;fails=0;
   c.subscribe(cfg.topic,{qos:0},(err,granted)=>{
    if(err||!granted||!granted.length||granted[0].qos===128){setStatus('Subscribe refused',false);log(`Broker refused topic ${cfg.topic} (check the broker access rules).`);return}
    setStatus('Connected',true);log(`Connected. Listening on ${cfg.topic}`);
   });
  });
 c.on('message', (topic, payload) => {
    onMessage(topic, payload, false);
});

  c.on('reconnect',()=>{
   if(client!==c)return;
   /* never reached the broker: stop after 3 tries and say why, instead of retrying forever */
   if(!everUp&&++fails>=3){
    log(`NOT CONNECTED: no answer from ${urlOf(cfg)} after 3 tries. Check: host spelled right; the port is the broker's WebSocket port (not 1883/8883); WSS needs a TLS WebSocket port; the path (often /mqtt); username/password; the broker allows WebSocket clients.`);
    disconnectWireless(true);setStatus('Connection failed',false);return;
   }
   setStatus('Reconnecting…',false)});
  c.on('offline',()=>{if(client===c)setStatus('Offline',false)});
  c.on('close',()=>{if(client===c&&!connected)return;if(client===c)setStatus('Disconnected',false)});
  c.on('error',e=>{log('ERROR: '+(e&&e.message||e));if(client===c)setStatus('Link error',false)});
 }
 function disconnectWireless(quiet,noSave){
  const had=!!client;
  if(client){const c=client;client=null;try{c.removeAllListeners();c.on('error',()=>{});c.end(true)}catch{}}
  if(link==='wireless')link=null;
  if(had&&session&&session.mode==='wireless'){if(noSave){if(!session.end)session.end=new Date()}else sessionEnd()}
  if(!quiet){setStatus('Not connected',false);log('Disconnected by the user')}
 }
 function connect(){
  if(cfg.mode==='wireless'){
   if(window.TBSerial?.isOpen()){toast('The wired / Bluetooth link is open. Disconnect it first.');return}
   connectWireless();
  }else{
   if(client){toast('The wireless link is connected. Disconnect it first.');return}
   connectSerial(cfg.mode);
  }
 }
 async function disconnect(){
  if(link==='wired'||link==='bluetooth'){
   const m=link;link=null;
   const saving=sessionEnd();              // started inside the click, so the Save dialog is allowed
   try{await TBSerial.close()}catch{}
   setStatus('Not connected',false);log(`${m==='wired'?'Wired port':'Bluetooth'} disconnected by the user`);
   await saving;return;
  }
  disconnectWireless(false);
 }

 /* ---- table ---- */
 const ago=ms=>{const s=Math.max(0,Math.round(ms/1000));return s<60?`${s} s ago`:s<3600?`${Math.floor(s/60)} min ${s%60} s ago`:`${Math.floor(s/3600)} h ago`};
 const avg=a=>a.length?Math.round(a.reduce((x,y)=>x+y,0)/a.length)/1000:0;
 function render(){
  const body=$('hbRows'),now=Date.now(),limit=cfg.offlineAfter*1000;
  let on=0;
  if(!devices.size){body.innerHTML='<tr><td colspan="6" class="hb-empty">No heartbeat yet. Connect, then wait for the device to send.</td></tr>'}
  else{
   body.textContent='';
   for(const r of [...devices.values()].sort((a,b)=>a.key.localeCompare(b.key))){
    const up=(now-r.last)<=limit;if(up)on++;
    const tr=document.createElement('tr');
    const cell=(t,cls)=>{const td=document.createElement('td');if(cls)td.className=cls;td.textContent=t;tr.appendChild(td);return td};
    const st=cell('');const dot=document.createElement('i');dot.className='hb-dot '+(up?'on':'off');st.append(dot,up?'Online':'Offline');
    cell(r.key);cell(ago(now-r.last));cell(r.intervals.length?avg(r.intervals).toFixed(1)+' s':'—');
    cell(String(r.count));cell(r.size+' B');          // full data is in Live messages
    body.appendChild(tr);
   }
  }
  $('cOnline').textContent=`${on} / ${devices.size}`;
  $('cCount').textContent=String(total);
  $('cLast').textContent=lastAt?ago(now-lastAt):'—';
  renderSession();
 }
 /* the Devices table itself as CSV */
 async function csv(){
  const now=Date.now(),limit=cfg.offlineAfter*1000;
  const rows=[['source','status','last_seen_date','last_seen_time','interval_s','count','bytes','last_data']];
  for(const r of devices.values()){const t=new Date(r.last);rows.push([r.key,(now-r.last)<=limit?'online':'offline',datePart(t),timePart(t),avg(r.intervals).toFixed(1),r.count,r.size,r.text])}
  if(rows.length===1){toast('The table is empty.');return}
  try{const n=await TBFiles.saveFile(`Heartbeat_table_${TBFiles.stamp(new Date())}.csv`,['csv'],()=>TBFiles.csvText(rows));if(n)toast(`Table saved: ${n}`)}
  catch(e){toast('Could not save: '+e.message)}
 }
 /* ⋮ more settings */
 function applyMore(){
  const open=!!cfg.more;
  $('hbMore').hidden=!open;
  const b=$('hbMoreBtn');b.classList.toggle('on',open);b.setAttribute('aria-expanded',String(open));b.title=open?'Hide the extra settings':'More settings';
 }

 document.addEventListener('DOMContentLoaded',()=>{
  fillDeviceList();toForm();hookSerial();
  document.querySelectorAll('[data-hbmode]').forEach(b=>b.addEventListener('click',()=>showMode(b.dataset.hbmode)));
  const fromHash=Object.keys(MODES).find(m=>location.hash==='#'+m);
  showMode(fromHash||cfg.mode);
  setStatus('Not connected',false);render();
  $('hbDevice').addEventListener('change',e=>useDevice(e.target.value));
  window.addEventListener('storage',e=>{if(e.key===DKEY)fillDeviceList()});
  $('hbPreset').addEventListener('change',applyPreset);
  for(const id of [...Object.keys(FIELDS),'hbOffline','hbHex','hbFilter','hbBaud'])$(id).addEventListener('change',fromForm);
  for(const id of ['hbPort','hbScheme'])$(id).addEventListener('input',fromForm);
  $('hbWPort').addEventListener('change',sideText);$('hbBtDev').addEventListener('change',sideText);
  $('hbAddPort').addEventListener('click',addPort);
  $('hbBtChoose').addEventListener('click',chooseBt);
  if('serial' in navigator){navigator.serial.addEventListener('connect',refreshPorts);navigator.serial.addEventListener('disconnect',refreshPorts)}
  $('hbConnect').addEventListener('click',connect);
  $('hbDisconnect').addEventListener('click',disconnect);
  $('hbCopyOta').addEventListener('click',()=>{
   try{const w=TBSettings.load();Object.assign(cfg,{preset:'custom',scheme:w.scheme,host:w.host,port:w.port,path:w.path,username:w.username,password:w.password});save(cfg);toForm();toast('Copied from the wireless firmware settings')}
   catch{toast('Could not read the wireless firmware settings')}
  });
  /* Clear = reset everything in this panel: table, Heartbeats, Received,
   * Session time, Last heartbeat and the data kept for "Save session CSV".
   * A connected link stays connected; counting starts again from the next data. */
  $('hbReset').addEventListener('click',()=>{
   devices.clear();total=0;lastAt=0;
   if(session){if(session.end||!link)session=null;else sessionStart(session.mode,'clear')}
   $('hbLastSrc').textContent='—';$('hbLastTime').textContent='waiting for data…';$('hbLastData').textContent='—';
   render();toast(link?'Cleared. Counting again from the next data.':'Cleared.');
  });
  $('hbCsv').addEventListener('click',csv);
  $('hbSaveNow').addEventListener('click',()=>saveSession(session,false));
  $('hbMoreBtn').addEventListener('click',()=>{cfg.more=!cfg.more;save(cfg);applyMore()});
  applyMore();
  $('clearConsole').addEventListener('click',()=>{$('hbLog').textContent='Console cleared.'});
  setInterval(render,1000);
 });
 /* closing / reloading the page: no "Leave site?" question, just close the broker link */
 window.addEventListener('beforeunload',()=>disconnectWireless(true,true));
})();
