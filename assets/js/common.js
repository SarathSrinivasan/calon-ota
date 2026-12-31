
(() => {
 const $=id=>document.getElementById(id);
 const stamp=()=>new Date().toLocaleTimeString();
 window.TBLog={
  write(msg){const el=$('log');if(!el)return;el.textContent+=`\n[${stamp()}] ${msg}`;el.scrollTop=el.scrollHeight;},
  clear(){const el=$('log');if(el)el.textContent='Console cleared.';}
 };
 window.tbToast=msg=>{const el=$('toast');if(!el)return;el.textContent=msg;el.classList.add('show');setTimeout(()=>el.classList.remove('show'),2400)};
 /* ---- Browser check: Web Serial needs desktop Chrome / Edge 89+ ---- */
 function browserBanner(){
  const page=document.body.dataset.page;
  if(!['ota','connectivity','console'].includes(page))return;
  let msg='';
  if(!('serial' in navigator)&&!('bluetooth' in navigator)){
   msg=!window.isSecureContext
    ? 'Wired and Bluetooth flashing are blocked: this page was opened over plain http from another PC. Open the website folder directly (double-click ota.html) or use http://localhost / https.'
    : 'Wired and Bluetooth flashing need Google Chrome or Microsoft Edge (version 89 or newer) on a desktop PC. Firefox, Safari and phone browsers cannot use a cable or Bluetooth (the wireless link still works).';
  }
  if(!msg)return;
  const b=document.createElement('div');b.className='env-banner';b.textContent='⚠ '+msg;
  document.querySelector('.main')?.prepend(b);
 }

 /* ---- Console tools on every console: Stop (freeze the view), Copy,
  *      Save log (.txt, you choose the name and folder), Clear ---- */
 const MAX_CHARS=300000;          // keep the last ~5000 lines: long flashes never slow the page down
 const MAX_ARCHIVE=8000000;       // Save log keeps up to ~8 MB, also lines trimmed from the view
 const pad=n=>String(n).padStart(2,'0');
 const fileStamp=d=>`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
 const fullStamp=d=>`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
 const FILE_TYPES={
  txt:{description:'Text log (.txt)',accept:{'text/plain':['.txt']},mime:'text/plain;charset=utf-8'},
  csv:{description:'CSV for Excel (.csv)',accept:{'text/csv':['.csv']},mime:'text/csv;charset=utf-8'}
 };
 /* Save a file. kinds: ['txt'] or ['csv'] or ['csv','txt'] (first = default).
  * make(kind) returns the file content for the chosen type.
  * Chrome / Edge: a real "Save as" dialog, you pick the folder, the name and
  * (when offered) the type. Other browsers: asks the name, saves to Downloads. */
 async function saveFile(suggested,kinds,make){
  if(typeof kinds==='string')kinds=[kinds];
  const kindOf=name=>{const m=/\.([a-z0-9]+)$/i.exec(name||'');const k=m&&m[1].toLowerCase();return kinds.includes(k)?k:kinds[0]};
  if(window.showSaveFilePicker){
   try{
    const h=await window.showSaveFilePicker({suggestedName:suggested,types:kinds.map(k=>({description:FILE_TYPES[k].description,accept:FILE_TYPES[k].accept}))});
    const w=await h.createWritable();await w.write(make(kindOf(h.name)));await w.close();
    return h.name;
   }catch(e){if(e&&e.name==='AbortError')return null;/* not allowed here (no click): fall back to download */}
  }
  let name=prompt(`File name (${kinds.map(k=>'.'+k).join(' or ')})`,suggested);
  if(name===null)return null;
  name=(name.trim()||suggested).replace(/[\\/:*?"<>|]+/g,'_');
  if(!new RegExp(`\\.(${kinds.join('|')})$`,'i').test(name))name+='.'+kinds[0];
  const k=kindOf(name);
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([make(k)],{type:FILE_TYPES[k].mime}));a.download=name;
  document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
  return name;
 }
 const saveText=(text,suggested)=>saveFile(suggested,['txt'],()=>text);
 /* CSV helpers (Excel opens UTF-8 correctly with the BOM) */
 const csvCell=v=>{const s=String(v??'');return /[",\r\n]/.test(s)||/^\s|\s$/.test(s)?`"${s.replace(/"/g,'""')}"`:s};
 const csvText=rows=>'\uFEFF'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n')+'\r\n';
 window.TBFiles={saveFile,saveText,csvText,csvCell,
  stamp:d=>`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`};
 function consoleTools(pre){
  const panel=pre.closest('.panel');if(!panel||pre.dataset.tools)return;pre.dataset.tools='1';
  let paused=false,newLines=0,lastLen=pre.textContent.length,trimming=false,lastSeen=pre.textContent;
  let lastText=pre.textContent,archive=pre.textContent,since=new Date();
  const wrap=document.createElement('span');wrap.className='con-btns';
  const mk=(text,title)=>{const b=document.createElement('button');b.type='button';b.className='ghost sm';b.textContent=text;b.title=title;return b};
  const pause=mk('⏸ Stop','Stop scrolling so you can read; new messages are still collected and saved');
  const copy=mk('⧉ Copy','Copy all console messages');
  const save=mk('🖫 Save log','Save everything in this console as a .txt file: choose the name and the folder');
  const recBtn=mk('● Record','Start recording: from now on every new message is recorded with date and time. Press again to stop and save it as .csv (Excel) or .txt.');
  wrap.append(recBtn,pause,copy,save);
  /* ---- Record: start -> live data is collected -> stop -> save as .txt ---- */
  let rec=null,recTimer=null;
  const msStamp=d=>`${fullStamp(d)}.${String(d.getMilliseconds()).padStart(3,'0')}`;
  /* every line gets the date and time at the moment it arrives */
  /* each entry: {t: arrival time, s: text}; saved as .csv or .txt */
  const recLine=s=>{if(rec&&s.trim()!==''){rec.lines.push({t:new Date(),s});rec.open=false}};
  const recFeed=delta=>{
   if(!rec||!delta)return;
   const parts=delta.split('\n');
   if(parts[0]!==''){if(rec.open&&rec.lines.length)rec.lines[rec.lines.length-1].s+=parts[0];else{rec.lines.push({t:new Date(),s:parts[0]});rec.open=true}}
   for(let i=1;i<parts.length;i++){if(parts[i]===''){rec.open=false;continue}rec.lines.push({t:new Date(),s:parts[i]});rec.open=true}
  };
  const datePart=d=>`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
  const timePart=d=>`${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  /* "[15:06:21] RX ‹ text" -> "RX ‹ text" for the CSV data column */
  const msgPart=s=>s.replace(/^\[[^\]]{4,16}\]\s?/,'');
  const dur=ms=>{const s=Math.floor(ms/1000);return `${pad(Math.floor(s/60))}:${pad(s%60)}`};
  const recShow=()=>{if(rec)recBtn.textContent=`■ Stop & save  ${dur(Date.now()-rec.start)} · ${rec.lines.length} lines`};
  async function recStop(){
   const r=rec;rec=null;clearInterval(recTimer);recTimer=null;
   recBtn.textContent='● Record';recBtn.classList.remove('on');recBtn.style.cssText='';
   const end=new Date();
   const title=(document.querySelector('.topbar h1')?.textContent||document.title).trim();
   const head=panel.querySelector('.panel-head h2')?.textContent.trim()||'Console';
   const make=kind=>kind==='csv'
    ? csvText([['date','time','ms','message'],...r.lines.map(x=>[datePart(x.t),timePart(x.t),String(x.t.getMilliseconds()).padStart(3,'0'),msgPart(x.s)])])
    : `TESTING BOOTLOADER - ${title} - ${head} - RECORDING\r\nStarted ${fullStamp(new Date(r.start))}   Stopped ${fullStamp(end)}   Duration ${dur(end-r.start)}   ${r.lines.length} lines\r\nEach line: date time.milliseconds   [console time] message\r\n${'-'.repeat(60)}\r\n${r.lines.map(x=>`${msStamp(x.t)}  ${x.s}`).join('\r\n')}\r\n`;
   const name=`${title.replace(/[^A-Za-z0-9]+/g,'_')}_record_${fileStamp(new Date(r.start))}.csv`;
   for(;;){
    let n=null;try{n=await saveFile(name,['csv','txt'],make)}catch(e){window.tbToast?.('Could not save: '+e.message)}
    if(n){window.tbToast?.(`Recording saved: ${n} (${r.lines.length} lines)`);return}
    if(confirm(`The recording (${r.lines.length} lines) is not saved yet.\n\nOK = choose where to save it again\nCancel = discard the recording`))continue;
    window.tbToast?.('Recording discarded');return;
   }
  }
  recBtn.onclick=()=>{
   if(rec){recStop();return}
   rec={start:Date.now(),lines:[],open:false};
   recBtn.classList.add('on');recBtn.style.cssText='background:#c0392b;color:#fff;border-color:#c0392b';
   recShow();recTimer=setInterval(recShow,1000);
   window.tbToast?.('Recording started. Press "Stop & save" when you are done.');
  };
  window.addEventListener('beforeunload',e=>{if(rec&&rec.lines.length){e.preventDefault();e.returnValue=''}});
  let clear=panel.querySelector('#clearConsole,#clearLog');
  if(!(clear&&clear.closest('.panel')===panel)){
   /* this console had no Clear button of its own */
   clear=mk('Clear','Clear this console');clear.classList.remove('sm');
   clear.onclick=()=>{pre.textContent='Console cleared.'};
   panel.querySelector('.panel-head')?.append(wrap,clear);
  }else clear.before(wrap);
  /* ---- Stop: freeze the VIEW only. A snapshot is shown in place of the
   * console; the real console stays hidden and keeps receiving, so data,
   * Record and Save log continue in the background. Resume shows it all. ---- */
  let frozen=null;
  const setFrozenText=t=>{if(frozen){const atEnd=frozen.scrollTop+frozen.clientHeight>=frozen.scrollHeight-4;frozen.textContent=t;if(atEnd)frozen.scrollTop=frozen.scrollHeight}};
  function freeze(){
   const h=pre.offsetHeight,cs=getComputedStyle(pre);
   frozen=document.createElement('pre');
   frozen.className=pre.className;frozen.dataset.tools='1';frozen.setAttribute('aria-label','Console (stopped)');
   frozen.style.cssText=`height:${h}px;min-height:${h}px;max-height:${h}px;margin:${cs.margin};flex:${cs.flex};overflow:auto;opacity:.92;outline:2px dashed rgba(192,57,43,.55);outline-offset:-2px`;
   frozen.textContent=pre.textContent;
   pre.before(frozen);frozen.scrollTop=pre.scrollTop;
   pre.style.display='none';
  }
  function unfreeze(){
   if(frozen){frozen.remove();frozen=null}
   pre.style.display='';pre.scrollTop=pre.scrollHeight;
  }
  pause.onclick=()=>{
   paused=!paused;
   if(paused){newLines=0;freeze();pause.textContent='▶ Resume';pause.classList.add('on');pause.title='The view is stopped. Data keeps arriving in the background (Record and Save log still get it). Press to show it.';}
   else{unfreeze();pause.textContent='⏸ Stop';pause.classList.remove('on');pause.title='Stop the view so you can read; data, Record and Save log keep running in the background';}
  };
  pause.title='Stop the view so you can read; data, Record and Save log keep running in the background';
  save.onclick=async()=>{
   const now=new Date();
   const title=(document.querySelector('.topbar h1')?.textContent||document.title).trim();
   const head=panel.querySelector('.panel-head h2')?.textContent.trim()||'Console';
   const body=archive.replace(/\r?\n/g,'\r\n');
   const text=`TESTING BOOTLOADER - ${title} - ${head}\r\nLog from ${fullStamp(since)} to ${fullStamp(now)}  (${body.split('\r\n').length} lines)\r\nEach line: [time] message\r\n${'-'.repeat(60)}\r\n${body}\r\n`;
   const page=(document.body.dataset.page||'console').replace(/[^a-z0-9-]/gi,'');
   try{const n=await saveText(text,`${title.replace(/[^A-Za-z0-9]+/g,'_')}_log_${fileStamp(now)}.txt`||`${page}_log.txt`);if(n)window.tbToast?.(`Log saved: ${n}`)}
   catch(e){window.tbToast?.('Could not save the log: '+e.message)}
  };
  copy.onclick=async()=>{const t=pre.textContent;let ok=false;
   try{await navigator.clipboard.writeText(t);ok=true}catch{}
   if(!ok){const a=document.createElement('textarea');a.value=t;a.style.cssText='position:fixed;left:-9999px';document.body.appendChild(a);a.select();try{ok=document.execCommand('copy')}catch{}a.remove();}
   window.tbToast?.(ok?`Copied ${t.split('\n').length} lines`:'Copy failed: select the text and press Ctrl+C');};
  new MutationObserver(()=>{
   if(trimming)return;
   const t=pre.textContent;
   /* keep the full log for "Save log": new lines are appended; any other
    * change (Clear, "Ready.") starts a new log */
   if(t.startsWith(lastText)){const delta=t.slice(lastText.length);archive+=delta;recFeed(delta);}
   else{archive=t;since=new Date();if(rec){recLine('--- console cleared ---');recFeed(t)}}
   if(archive.length>MAX_ARCHIVE)archive='… older lines removed …\n'+archive.slice(-Math.floor(MAX_ARCHIVE*0.9));
   if(t.length>MAX_CHARS){trimming=true;const keep=t.slice(-Math.floor(MAX_CHARS*0.8));pre.textContent='… older messages removed from the view (Save log still has them) …\n'+keep.slice(keep.indexOf('\n')+1);trimming=false;}
   lastText=pre.textContent;
   if(paused){
    if(t.startsWith(lastSeen))newLines+=(t.slice(lastSeen.length).match(/\n/g)||[]).length;
    else setFrozenText(pre.textContent);           // Clear pressed while stopped: show it
    pause.textContent=`▶ Resume (${newLines} new)`;
   }
   lastSeen=pre.textContent;lastLen=lastSeen.length;
  }).observe(pre,{childList:true,characterData:true,subtree:true});
 }

 document.addEventListener('DOMContentLoaded',()=>{
  browserBanner();
  document.querySelectorAll('pre.live-console,pre#log').forEach(consoleTools);
  $('clearLog')?.addEventListener('click',()=>TBLog.clear());
  $('clearLog2')?.addEventListener('click',()=>TBLog.clear());
  const cfg=TBSettings.load();
  $('profileDevice') && ($('profileDevice').textContent=cfg.deviceId);
  $('profileBroker') && ($('profileBroker').textContent=`${cfg.host}:${cfg.port}`);
 });
})();
