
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
  if(!('serial' in navigator)){
   msg=!window.isSecureContext
    ? 'Wired flashing is blocked: this page was opened over plain http from another PC. Open the website folder directly (double-click ota.html) or use http://localhost / https.'
    : 'Wired flashing needs Google Chrome or Microsoft Edge (version 89 or newer) on a desktop PC. Firefox, Safari and phone browsers have no Web Serial.';
  }
  if(!msg)return;
  const b=document.createElement('div');b.className='env-banner';b.textContent='⚠ '+msg;
  document.querySelector('.main')?.prepend(b);
 }

 /* ---- Console tools: Pause (freeze the view) + Copy, on every console ---- */
 const MAX_CHARS=300000;          // keep the last ~5000 lines: long flashes never slow the page down
 function consoleTools(pre){
  const panel=pre.closest('.panel');if(!panel||pre.dataset.tools)return;pre.dataset.tools='1';
  let paused=false,saved=0,newLines=0,lastLen=pre.textContent.length,trimming=false;
  const wrap=document.createElement('span');wrap.className='con-btns';
  const pause=document.createElement('button');pause.type='button';pause.className='ghost sm';pause.textContent='⏸ Pause';pause.title='Stop scrolling so you can read; new messages are still collected';
  const copy=document.createElement('button');copy.type='button';copy.className='ghost sm';copy.textContent='⧉ Copy';copy.title='Copy all console messages';
  wrap.append(pause,copy);
  const clear=panel.querySelector('#clearConsole,#clearLog');
  if(clear&&clear.closest('.panel')===panel)clear.before(wrap);else panel.querySelector('.panel-head')?.append(wrap);
  pause.onclick=()=>{paused=!paused;if(paused){saved=pre.scrollTop;newLines=0;pause.textContent='▶ Resume';pause.classList.add('on');}
   else{pause.textContent='⏸ Pause';pause.classList.remove('on');pre.scrollTop=pre.scrollHeight;}};
  copy.onclick=async()=>{const t=pre.textContent;let ok=false;
   try{await navigator.clipboard.writeText(t);ok=true}catch{}
   if(!ok){const a=document.createElement('textarea');a.value=t;a.style.cssText='position:fixed;left:-9999px';document.body.appendChild(a);a.select();try{ok=document.execCommand('copy')}catch{}a.remove();}
   window.tbToast?.(ok?`Copied ${t.split('\n').length} lines`:'Copy failed: select the text and press Ctrl+C');};
  new MutationObserver(()=>{
   if(trimming)return;
   const t=pre.textContent;
   if(t.length>MAX_CHARS){trimming=true;const keep=t.slice(-Math.floor(MAX_CHARS*0.8));pre.textContent='… older messages removed (use Copy before Clear to keep a log) …\n'+keep.slice(keep.indexOf('\n')+1);trimming=false;}
   if(paused){newLines+=Math.max(0,(t.length-lastLen)>0?(t.slice(lastLen).match(/\n/g)||[]).length:0);pre.scrollTop=saved;pause.textContent=`▶ Resume (${newLines} new)`;}
   lastLen=pre.textContent.length;
  }).observe(pre,{childList:true,characterData:true,subtree:true});
  pre.addEventListener('scroll',()=>{if(paused)saved=pre.scrollTop;});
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
