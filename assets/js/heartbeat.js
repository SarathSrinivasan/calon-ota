(() => {
 /* Heartbeat monitor. Separate settings and its own MQTT client, so the
  * firmware-update pages and their saved settings are not touched. */
 const KEY='testingBootloader.heartbeat.v1';
 const PRESETS={
  hivemq:{scheme:'wss',host:'broker.hivemq.com',port:'8884',path:'/mqtt'},
  emqx:{scheme:'wss',host:'broker.emqx.io',port:'8084',path:'/mqtt'}
 };
 const defaults={preset:'hivemq',...PRESETS.hivemq,username:'',password:'',topic:'telemetry/bms/raw',offlineAfter:30,hex:false};
 const $=id=>document.getElementById(id);
 const load=()=>{try{return {...defaults,...JSON.parse(localStorage.getItem(KEY)||'{}')}}catch{return {...defaults}}};
 const save=s=>{try{localStorage.setItem(KEY,JSON.stringify(s))}catch{}};
 let cfg=load(), client=null, connected=false, total=0, lastAt=0;
 const devices=new Map();           // topic -> record
 const MAX_LOG=400;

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
 const log=t=>{const el=$('hbLog');if(!el)return;el.textContent+=`\n[${stamp()}] ${t}`;
  const lines=el.textContent.split('\n');if(lines.length>MAX_LOG)el.textContent=lines.slice(-MAX_LOG).join('\n');el.scrollTop=el.scrollHeight};

 function setStatus(text,ok){
  connected=!!ok;
  const s=$('hbStatus');if(s){s.textContent=text;s.className='status '+(ok?'good':'muted')}
  const h=$('hbHeaderStatus');if(h)h.textContent='Heartbeat · '+text.toLowerCase();
  const d=$('hbDot');if(d)d.className='dot '+(ok?'good':'');
  $('cBroker').textContent=text;
  $('hbConnect').disabled=!!client;$('hbDisconnect').disabled=!client;
 }

 /* ---- form <-> settings ---- */
 const FIELDS={hbScheme:'scheme',hbHost:'host',hbPort:'port',hbPath:'path',hbUser:'username',hbPass:'password',hbTopic:'topic'};
 function toForm(){
  $('hbPreset').value=cfg.preset;
  for(const [id,k] of Object.entries(FIELDS))$(id).value=cfg[k]??'';
  $('hbOffline').value=cfg.offlineAfter;$('hbHex').checked=!!cfg.hex;
  const custom=cfg.preset==='custom';
  for(const id of ['hbScheme','hbHost','hbPort','hbPath'])$(id).disabled=!custom;
  refreshUrl();
 }
 function fromForm(){
  for(const [id,k] of Object.entries(FIELDS))cfg[k]=$(id).value.trim();
  cfg.offlineAfter=Math.max(2,Number($('hbOffline').value)||30);
  cfg.hex=$('hbHex').checked;
  save(cfg);refreshUrl();
 }
 function refreshUrl(){
  $('hbUrl').textContent=cfg.host?urlOf(cfg):'—';
  $('sideBroker').textContent=cfg.host?`${cfg.host}:${cfg.port}`:'not configured';
  const w=$('hbPortWarn');if(w){const m=portProblem(cfg);w.hidden=!m;w.textContent=m||''}
 }

 /* ---- saved devices (Devices & profiles), read only ---- */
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

 /* ---- receive ---- */
 function onMessage(topic,payload){
  const b=bytesOf(payload),d=describe(b),now=Date.now();
  total++;lastAt=now;
  const key=d.id?`${topic} · ${d.id}`:topic;
  let r=devices.get(key);
  if(!r){r={key,count:0,first:now,last:0,intervals:[],size:0,text:''};devices.set(key,r)}
  if(r.last)r.intervals.push(now-r.last);if(r.intervals.length>20)r.intervals.shift();
  r.last=now;r.count++;r.size=b.length;r.text=d.text;
  log(`${topic} (${b.length} B) ${cfg.hex?hex(b,200):(d.binary?hex(b,48):d.text)}`);
  render();
 }

 /* ---- connect ---- */
 function connect(){
  if(typeof mqtt==='undefined'){window.tbToast?.('The wireless library did not load. Check the assets/vendor folder.');return}
  fromForm();
  if(!cfg.host||!cfg.port){window.tbToast?.('Enter the broker host and WebSocket port.');return}
  if(!cfg.topic){window.tbToast?.('Enter the heartbeat topic.');return}
  if(location.protocol==='https:'&&cfg.scheme==='ws'){window.tbToast?.('This page is https, so the broker must use WSS (secure).');return}
  const bad=portProblem(cfg);if(bad){log('NOT CONNECTED: '+bad);window.tbToast?.('Wrong port for a browser, see the console');setStatus('Wrong port',false);return}
  disconnect(true);
  let everUp=false,fails=0;
  const cid='TB_HEARTBEAT_'+Math.random().toString(36).slice(2,9);
  const o={clientId:cid,clean:true,connectTimeout:15000,keepalive:30,reconnectPeriod:3000,protocolVersion:4};
  if(cfg.username)o.username=cfg.username;if(cfg.password)o.password=cfg.password;
  setStatus('Connecting…',false);log(`Connecting to ${urlOf(cfg)} …`);
  let c;try{c=mqtt.connect(urlOf(cfg),o)}catch(e){setStatus('Connection failed',false);log('ERROR: '+e.message);return}
  client=c;$('hbConnect').disabled=true;$('hbDisconnect').disabled=false;
  c.on('connect',()=>{
   everUp=true;fails=0;
   c.subscribe(cfg.topic,{qos:0},(err,granted)=>{
    if(err||!granted||!granted.length||granted[0].qos===128){setStatus('Subscribe refused',false);log(`Broker refused topic ${cfg.topic} (check the broker access rules).`);return}
    setStatus('Connected',true);log(`Connected. Listening on ${cfg.topic}`);
   });
  });
  c.on('message',onMessage);
  c.on('reconnect',()=>{
   if(client!==c)return;
   /* never reached the broker: stop after 3 tries and say why, instead of retrying forever */
   if(!everUp&&++fails>=3){
    log(`NOT CONNECTED: no answer from ${urlOf(cfg)} after 3 tries. Check: host spelled right; the port is the broker's WebSocket port (not 1883/8883); WSS needs a TLS WebSocket port; the path (often /mqtt); username/password; the broker allows WebSocket clients.`);
    disconnect(true);setStatus('Connection failed',false);return;
   }
   setStatus('Reconnecting…',false)});
  c.on('offline',()=>{if(client===c)setStatus('Offline',false)});
  c.on('close',()=>{if(client===c&&!connected)return;if(client===c)setStatus('Disconnected',false)});
  c.on('error',e=>{log('ERROR: '+(e&&e.message||e));if(client===c)setStatus('Link error',false)});
 }
 function disconnect(quiet){
  if(client){const c=client;client=null;try{c.removeAllListeners();c.on('error',()=>{});c.end(true)}catch{}}
  if(!quiet){setStatus('Not connected',false);log('Disconnected by the user')}
 }

 /* ---- table ---- */
 const ago=ms=>{const s=Math.max(0,Math.round(ms/1000));return s<60?`${s} s ago`:s<3600?`${Math.floor(s/60)} min ${s%60} s ago`:`${Math.floor(s/3600)} h ago`};
 const avg=a=>a.length?Math.round(a.reduce((x,y)=>x+y,0)/a.length)/1000:0;
 function render(){
  const body=$('hbRows'),now=Date.now(),limit=cfg.offlineAfter*1000;
  let on=0;
  if(!devices.size){body.innerHTML='<tr><td colspan="7" class="hb-empty">No heartbeat yet. Connect, then wait for the device to publish.</td></tr>'}
  else{
   body.textContent='';
   for(const r of [...devices.values()].sort((a,b)=>a.key.localeCompare(b.key))){
    const up=(now-r.last)<=limit;if(up)on++;
    const tr=document.createElement('tr');
    const cell=(t,cls)=>{const td=document.createElement('td');if(cls)td.className=cls;td.textContent=t;tr.appendChild(td);return td};
    const st=cell('');const dot=document.createElement('i');dot.className='hb-dot '+(up?'on':'off');st.append(dot,up?'Online':'Offline');
    cell(r.key);cell(ago(now-r.last));cell(r.intervals.length?avg(r.intervals).toFixed(1)+' s':'—');
    cell(String(r.count));cell(r.size+' B');cell(r.text,'data');
    body.appendChild(tr);
   }
  }
  $('cOnline').textContent=`${on} / ${devices.size}`;
  $('cCount').textContent=String(total);
  $('cLast').textContent=lastAt?ago(now-lastAt):'—';
 }
 function csv(){
  const q=s=>`"${String(s).replace(/"/g,'""')}"`,rows=[['device','status','last_seen','interval_s','count','bytes','data']];
  const now=Date.now(),limit=cfg.offlineAfter*1000;
  for(const r of devices.values())rows.push([r.key,(now-r.last)<=limit?'online':'offline',new Date(r.last).toISOString(),avg(r.intervals).toFixed(1),r.count,r.size,r.text]);
  const blob=new Blob([rows.map(x=>x.map(q).join(',')).join('\r\n')],{type:'text/csv'});
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='heartbeat-devices.csv';document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
 }

 document.addEventListener('DOMContentLoaded',()=>{
  fillDeviceList();toForm();setStatus('Not connected',false);render();
  $('hbDevice').addEventListener('change',e=>useDevice(e.target.value));
  window.addEventListener('storage',e=>{if(e.key===DKEY)fillDeviceList()});
  $('hbPreset').addEventListener('change',applyPreset);
  for(const id of [...Object.keys(FIELDS),'hbOffline','hbHex'])$(id).addEventListener('change',fromForm);
  for(const id of ['hbPort','hbScheme'])$(id).addEventListener('input',fromForm);
  $('hbConnect').addEventListener('click',connect);
  $('hbDisconnect').addEventListener('click',()=>disconnect(false));
  $('hbCopyOta').addEventListener('click',()=>{
   try{const w=TBSettings.load();Object.assign(cfg,{preset:'custom',scheme:w.scheme,host:w.host,port:w.port,path:w.path,username:w.username,password:w.password});save(cfg);toForm();window.tbToast?.('Copied from the wireless firmware settings')}
   catch{window.tbToast?.('Could not read the wireless firmware settings')}
  });
  $('hbReset').addEventListener('click',()=>{devices.clear();total=0;lastAt=0;render()});
  $('hbCsv').addEventListener('click',csv);
  $('clearConsole').addEventListener('click',()=>{$('hbLog').textContent='Console cleared.'});
  setInterval(render,1000);
 });
 window.addEventListener('beforeunload',()=>disconnect(true));
})();
