/* Saved-device picker. Put <div id="devicePicker"></div> on a page and this
 * fills it with a list of the profiles saved on "Devices & profiles".
 * Choosing one makes it the active target (same effect as "Use" on that page):
 * broker, topics and device ID. It is locked while the wireless link is
 * connected, because a connected link keeps its broker until disconnected. */
(() => {
 const DKEY='testingBootloader.devices.v1';
 const FIELDS=['scheme','host','port','path','username','password','deviceId','clientId','qos','rxTopic','statusTopic'];
 const $=id=>document.getElementById(id);
 const saved=()=>{try{const a=JSON.parse(localStorage.getItem(DKEY)||'[]');return Array.isArray(a)?a.filter(d=>d&&d.deviceId):[]}catch{return[]}};
 const list=()=>{const cur=TBSettings.load(),rows=saved();
  if(!rows.some(d=>d.deviceId===cur.deviceId))rows.unshift({name:'Current settings',...cur});return rows};
 const urlOf=c=>{let p=c.path||'/mqtt';if(!p.startsWith('/'))p='/'+p;return `${c.scheme}://${c.host}:${c.port}${p}`};
 let sel=null,info=null;

 /* 1883 / 8883 are the modem's plain MQTT ports; a browser needs the WebSocket port. */
 function portProblem(c){
  const p=String(c.port||'').trim();
  if(p==='1883')return 'This device uses port 1883, the plain MQTT port of the modem. A browser cannot connect to it: on Devices & profiles set the broker\'s WebSocket port (for example 8083 for WS, or 8084 / 8884 / 443 for WSS).';
  if(p==='8883')return 'This device uses port 8883 (MQTT over TLS for devices). A browser cannot connect to it: set the broker\'s secure WebSocket port (for example 8084, 8884 or 443).';
  return '';
 }
 let warn=null;
 function describe(){
  const c=TBSettings.load();
  if(info)info.textContent=`${urlOf(c)}  ·  send: ${c.rxTopic}  ·  receive: ${c.statusTopic}`;
  if(warn){const m=portProblem(c);warn.hidden=!m;warn.textContent=m?'⚠ '+m:''}
 }
 /* refresh the other fields of the page that show the active device */
 function refreshPage(){
  const c=TBSettings.load();
  for(const k of FIELDS){const e=$('cfg_'+k);if(e)e.value=c[k]??''}
  const set=(id,t)=>{const e=$(id);if(e)e.textContent=t};
  set('mqttUrlPreview',urlOf(c));set('profileDevice',c.deviceId);set('profileBroker',`${c.host}:${c.port}`);
  set('targetId',c.deviceId);set('mTermTopic',c.rxTopic||'—');
  describe();
  document.dispatchEvent(new CustomEvent('tb:device-changed',{detail:c}));
 }
 function choose(id){
  if(window.TBMQTT?.isConnected()){
   window.tbToast?.('Disconnect the wireless link first, then choose another device.');
   sel.value=TBSettings.load().deviceId;return;
  }
  const d=list().find(x=>x.deviceId===id);if(!d)return;
  const cur=TBSettings.load(),next={...cur};
  for(const k of FIELDS)if(d[k]!==undefined&&d[k]!==null)next[k]=d[k];
  TBSettings.save(next);refreshPage();
  window.tbToast?.(`Active device: ${id}`);
 }
 function build(host){
  host.textContent='';
  const wrap=document.createElement('div');wrap.className='field';
  const lab=document.createElement('label');lab.htmlFor='devicePickerSelect';lab.textContent='Saved device';
  sel=document.createElement('select');sel.id='devicePickerSelect';
  const cur=TBSettings.load().deviceId;
  for(const d of list()){const o=document.createElement('option');o.value=d.deviceId;o.textContent=d.name&&d.name!==d.deviceId?`${d.name} · ${d.deviceId}`:d.deviceId;o.selected=d.deviceId===cur;sel.appendChild(o)}
  info=document.createElement('span');info.className='hint';
  warn=document.createElement('span');warn.className='hint';warn.hidden=true;
  warn.style.cssText='display:block;margin-top:6px;padding:8px 10px;border-radius:8px;background:rgba(231,76,60,.12);color:#c0392b';
  const more=document.createElement('a');more.href='devices.html';more.textContent='Add or edit saved devices';more.className='hint';
  wrap.append(lab,sel,info,warn,more);host.appendChild(wrap);
  sel.addEventListener('change',()=>choose(sel.value));
  describe();
 }
 document.addEventListener('DOMContentLoaded',()=>{
  const host=$('devicePicker');if(!host||!window.TBSettings)return;
  build(host);refreshPage();
  document.getElementById('saveWireless')?.addEventListener('click',()=>setTimeout(describe,0));   // re-check after "Save"
  document.addEventListener('tb:mqtt-state',e=>{sel.disabled=!!e.detail?.connected;sel.title=sel.disabled?'Disconnect the wireless link to change the device':''});
  window.addEventListener('storage',e=>{if(e.key===DKEY)build(host)});
 });
})();
