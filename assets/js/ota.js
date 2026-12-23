(() => {
 const $=id=>document.getElementById(id);
 // Universal raw-BIN handling: a .bin file does not encode its target MCU,
 // load address, flash partition or SRAM size. Never apply one MCU's memory
 // map to every file. The target bootloader/device remains authoritative.
 const CHUNK=512;
 let busy=false, mqttReady=false;
 const auditStart={};
 function auditBegin(method,file,bytes,crc){auditStart[method]={at:Date.now(),file:file.name,bytes:bytes.length,crc:`0x${crc.toString(16).toUpperCase().padStart(8,'0')}`};}
 function auditEnd(method,result,evidence){const a=auditStart[method];if(!a)return;const cfg=TBSettings.load();window.TBHistory?.record({method,deviceId:cfg.deviceId,fileName:a.file,bytes:a.bytes,crc32:a.crc,duration:`${((Date.now()-a.at)/1000).toFixed(1)} s`,result,evidence});delete auditStart[method];}
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 function crc32(b){let c=0xffffffff;for(const x of b){c^=x;for(let i=0;i<8;i++)c=(c&1)?(c>>>1)^0xedb88320:c>>>1}return(c^0xffffffff)>>>0}
 function validate(b){
  // MQTT and USART use the same neutral file pre-check. Only reject a file
  // that cannot contain the two mandatory Cortex-M vector words. Do not infer
  // MCU family or reject stack/reset vectors using a hard-coded memory map.
  if(b.length<8)throw Error(`BIN is too small to contain a vector table (${b.length} bytes).`);
  const v=new DataView(b.buffer,b.byteOffset,b.byteLength);
  const sp=v.getUint32(0,true),rv=v.getUint32(4,true);
  const spText=`0x${sp.toString(16).toUpperCase().padStart(8,'0')}`;
  const rvText=`0x${rv.toString(16).toUpperCase().padStart(8,'0')}`;
  const info=`Vector preview: initial SP ${spText}, reset vector ${rvText}. MCU and flash layout are not inferred from raw BIN; target bootloader/device performs final validation.`;
  const targetInfo=$('mqttVectorInfo')||$('mqttFileInfo');
  if($('mqttVectorInfo'))$('mqttVectorInfo').textContent=info;
  return crc32(b);
 }
 // STM32G0B1 master application layout shared with ota_config.h.
 const MASTER_APP_START=0x0800A000,MASTER_APP_END=0x080447FF,MASTER_APP_MAX=234*1024;
 const MASTER_SRAM_START=0x20000000,MASTER_SRAM_END=0x20024000;
 // F103CB slave layout shared with slave_proto.h (bank 1 = running application).
 const SLAVE_BANK1=0x08005800,SLAVE_BANK_SIZE=53*1024,SLAVE_SRAM_START=0x20000000,SLAVE_SRAM_END=0x20005000;
 let slaveMask=0; // bit n = slave DIP address n selected for the addressed RS485 update
 function validateUart(b){
  if(b.length<8)throw Error(`BIN is too small to contain a vector table (${b.length} bytes).`);
  const v=new DataView(b.buffer,b.byteOffset,b.byteLength);
  const sp=v.getUint32(0,true),rv=v.getUint32(4,true);
  const hex=n=>`0x${n.toString(16).toUpperCase().padStart(8,'0')}`;
  if($('uartTargetMode')?.value==='slavebus'){
   // F103CB slave flash map (slave_proto.h): bank 1 at 0x08005800, 53 KiB, SRAM 20 KiB.
   if(b.length>SLAVE_BANK_SIZE)throw Error(`F103 slave image is ${b.length.toLocaleString()} bytes; maximum is ${SLAVE_BANK_SIZE.toLocaleString()} bytes (53 KiB).`);
   const sreset=rv&0xfffffffe;
   if(sp<SLAVE_SRAM_START+0x400||sp>SLAVE_SRAM_END||(sp&3)!==0)throw Error(`Initial stack pointer ${hex(sp)} is outside F103 SRAM ${hex(SLAVE_SRAM_START)}–${hex(SLAVE_SRAM_END)}.`);
   if((rv&1)===0||sreset<SLAVE_BANK1||sreset>=SLAVE_BANK1+b.length)throw Error(`Reset vector ${hex(rv)} is outside slave bank 1. Link the slave application at ${hex(SLAVE_BANK1)} (FLASH ORIGIN 0x08005800, LENGTH 53K).`);
   if($('uartVectorInfo'))$('uartVectorInfo').textContent=`F103 slave image: initial SP ${hex(sp)}, reset vector ${hex(rv)}, linked for slave bank 1 at ${hex(SLAVE_BANK1)}.`;
   return crc32(b);
  }
  if($('uartTargetMode')?.value==='slave'){
   if(b.length>48*1024)throw Error(`F103 relay image exceeds 48 KiB (${b.length.toLocaleString()} bytes).`);
   if($('uartVectorInfo'))$('uartVectorInfo').textContent=`F103 relay image: initial SP ${hex(sp)}, reset vector ${hex(rv)}. The F103 bootloader performs final memory-map validation.`;
   return crc32(b);
  }
  if(b.length>MASTER_APP_MAX)throw Error(`BIN is too large: ${b.length.toLocaleString()} bytes; maximum is ${MASTER_APP_MAX.toLocaleString()} bytes.`);
  const reset=rv&0xfffffffe;
  if(sp<MASTER_SRAM_START||sp>MASTER_SRAM_END||(sp&7)!==0)throw Error(`Initial stack pointer ${hex(sp)} is outside aligned STM32G0B1 SRAM ${hex(MASTER_SRAM_START)}–${hex(MASTER_SRAM_END)}.`);
  if((rv&1)===0||reset<MASTER_APP_START||reset>MASTER_APP_END)throw Error(`Reset vector ${hex(rv)} is not a Thumb address in application region ${hex(MASTER_APP_START)}–${hex(MASTER_APP_END)}. Build the application at ${hex(MASTER_APP_START)}.`);
  const crc=crc32(b);
  if($('uartVectorInfo'))$('uartVectorInfo').textContent=`STM32G0B1 image: initial SP ${hex(sp)}, reset vector ${hex(rv)}, linked for application region ${hex(MASTER_APP_START)}–${hex(MASTER_APP_END)}.`;
  return crc;
 }
 function applyUartProfile(){
  const sel=$('usartSelect'),cfg=TBSettings.load();
  let iface=sel?.value||cfg.usart||'USART2';
  if(sel && ![...sel.options].some(o=>o.value===iface))iface=sel.options[0]?.value||'USART2';
  if(sel)sel.value=iface;
  selectedUsart=iface;
  TBSettings.save({...cfg,usart:iface});
  if($('serialSettingsLabel'))$('serialSettingsLabel').textContent=`${iface} · ${$('serialBaud')?.value||cfg.serialBaud||'115200'} · 8-N-1`;
  const input=$('uartBinFile');if(input?.files?.length)loadBin('uart');
 }

 function state(s){if($('transferState'))$('transferState').textContent=s}
 function progress(n,label){if($('progress'))$('progress').value=n;if($('progressText'))$('progressText').textContent=label||`${n}%`}
 function setReady(on){mqttReady=!!on;const b=$('startMqttOta'),s=$('mqttReadyState');if(s){s.textContent=on?'OTA_READY received · ready to update':'Waiting for device OTA_READY';s.className='status '+(on?'good':'muted')}if(b){const valid=!!$('mqttBinFile')?.dataset.valid;b.disabled=!on||!valid||!window.TBMQTT?.isConnected?.()||busy;b.classList.toggle('ready-highlight',on&&!b.disabled)}}
 async function loadBin(kind){const mqtt=kind==='mqtt',input=$(mqtt?'mqttBinFile':'uartBinFile'),info=$(mqtt?'mqttFileInfo':'uartFileInfo'),button=$(mqtt?'startMqttOta':'startUartOta');const file=input?.files?.[0];if(!file){if(info)info.textContent=`No ${kind.toUpperCase()} BIN selected.`;if(input)delete input.dataset.valid;if(button)button.disabled=true;if(mqtt)setReady(false);else updateUartButton();return}try{const b=new Uint8Array(await file.arrayBuffer()),c=mqtt?validate(b):validateUart(b);if(input)input.dataset.valid='1';if(info)info.textContent=`${file.name} · ${b.length.toLocaleString()} bytes · CRC32 0x${c.toString(16).toUpperCase().padStart(8,'0')} · CRC calculated · bootloader validates target image`;if(mqtt)setReady(mqttReady);else if(!mqtt)updateUartButton();if($('uartBinSummary')&&!mqtt)$('uartBinSummary').textContent=info.textContent;TBLog.write(`${kind.toUpperCase()} BIN validated: ${file.name}, ${b.length} bytes.`)}catch(e){if(input)delete input.dataset.valid;if(info)info.textContent=`INVALID IMAGE: ${e.message}`;if(button)button.disabled=true;if(mqtt)setReady(false);else updateUartButton();TBLog.write(`${kind.toUpperCase()} BIN validation failed: ${e.message}`)}}
 async function sendWithAck(payload,predicate,timeout=15000,retries=4){for(let a=1;a<=retries;a++){TBMQTT.drain();await TBMQTT.publish(payload);try{const result=await TBMQTT.waitFor(predicate,timeout);if(result==='OTA_FAILED')throw Error('Device reported OTA_FAILED.');return result}catch(e){if(a===retries)throw e;TBLog.write(`No acknowledgement; retry ${a+1}/${retries}.`)}}}
 async function mqttOta(){if(busy)return;if(!window.TBMQTT?.isConnected?.())throw Error('MQTT is not connected.');if(!mqttReady)throw Error('Waiting for device OTA_READY.');const f=$('mqttBinFile').files[0];if(!f||!$('mqttBinFile').dataset.valid)throw Error('Select a valid MQTT BIN file.');busy=true;setReady(false);progress(0);state('Sending BEGIN…');try{const bytes=new Uint8Array(await f.arrayBuffer()),crc=validate(bytes),crcHex=crc.toString(16).toUpperCase().padStart(8,'0');auditBegin('MQTT',f,bytes,crc);TBLog.write(`MQTT OTA BEGIN: ${bytes.length} bytes; CRC32 0x${crcHex}.`);await sendWithAck(`BEGIN,${bytes.length},${crcHex}`,v=>v==='BEGIN_OK'||v==='OTA_FAILED',12000,5);let offset=0;while(offset<bytes.length){const chunk=bytes.slice(offset,Math.min(offset+CHUNK,bytes.length)),next=offset+chunk.length,hex=Array.from(chunk,x=>x.toString(16).padStart(2,'0')).join('').toUpperCase();state(`MQTT transfer ${Math.floor(next/bytes.length*100)}%`);const ack=await sendWithAck(`DATA,${offset},${hex}`,v=>v===`ACK,${next}`||v==='OTA_FAILED',15000,5);if(ack==='OTA_FAILED')throw Error('Device reported OTA_FAILED.');offset=next;progress(Math.floor(offset/bytes.length*100),`${Math.floor(offset/bytes.length*100)}% · ${offset}/${bytes.length} bytes`)}state('Waiting for final device validation…');const end=await sendWithAck('END',v=>v==='OTA_SUCCESS'||v==='OTA_FAILED',25000,3);if(end!=='OTA_SUCCESS')throw Error('Device reported '+end);state('OTA_SUCCESS · staged image validated');progress(100,'100% · device confirmed OTA_SUCCESS');TBLog.write('OTA_SUCCESS received from device.');auditEnd('MQTT','SUCCESS','Device replied OTA_SUCCESS (staging validation)')}catch(e){state('MQTT OTA failed');TBLog.write('MQTT OTA ERROR: '+e.message);auditEnd('MQTT','FAILED',e.message);throw e}finally{busy=false;setReady(mqttReady)}}
 // UART transport. The selected USART label is a wiring/profile choice; Web Serial selects the USB adapter COM port.
 let serialPort=null,serialReader=null,serialWriter=null,serialConnected=false,serialBytes=[],selectedUsart='USART1';const ACK=0x06,NAK=0x15,UART_CHUNK=256;
 function updateUartButton(){const b=$('startUartOta');const bus=$('uartTargetMode')?.value==='slavebus';if(b)b.disabled=busy||!serialConnected||!$('uartBinFile')?.dataset.valid||(bus&&!slaveMask);const sc=$('slaveScan');if(sc)sc.disabled=busy||!serialConnected;}

 function serialLog(text){const el=$('uartLiveConsole');if(el){el.textContent+=text;el.scrollTop=el.scrollHeight}TBLog.write(text.trim());document.dispatchEvent(new CustomEvent('tb:serial-log',{detail:{text,usart:selectedUsart,time:Date.now()}}))}
 // Device text is printed in whole lines so page messages never split a
 // device line in two. A partial line is flushed after a short idle time.
 let devicePending='',deviceFlushTimer=null;
 function deviceFlush(){clearTimeout(deviceFlushTimer);deviceFlushTimer=null;if(devicePending){const t=devicePending;devicePending='';serialLog(t)}}
 function deviceText(txt){devicePending+=txt;const i=devicePending.lastIndexOf('\n');if(i>=0){const done=devicePending.slice(0,i+1);devicePending=devicePending.slice(i+1);serialLog(done)}clearTimeout(deviceFlushTimer);if(devicePending)deviceFlushTimer=setTimeout(deviceFlush,120)}
 async function serialPump(){try{while(serialConnected){const r=await serialReader.read();if(r.done){if(serialConnected){serialLog(`\n[${selectedUsart}] USB-UART port disconnected.\n`);await disconnectSerial()}break}if(r.value){for(const b of r.value)serialBytes.push(b);if(serialBytes.length>16384)serialBytes.splice(0,serialBytes.length-16384);const txt=new TextDecoder().decode(r.value).replace(/[^\x09\x0A\x0D\x20-\x7E]/g,'');if(txt)deviceText(txt)}}}catch(e){if(serialConnected){serialLog(`\n[${selectedUsart} read error] ${e.message}\n`);await disconnectSerial()}}}
 async function serialWrite(b){if(!serialWriter)throw Error('USB-UART is not connected');await serialWriter.write(b)}
 async function waitText(text,timeout){const until=Date.now()+timeout;while(Date.now()<until){const raw=String.fromCharCode(...serialBytes);const ix=raw.indexOf(text);if(ix>=0){serialBytes.splice(0,ix+text.length);return true}await wait(10)}throw Error(`Timeout waiting for ${text}`)}
 async function waitAck(timeout){const until=Date.now()+timeout;while(Date.now()<until){const a=serialBytes.indexOf(ACK),n=serialBytes.indexOf(NAK),i=a<0?n:n<0?a:Math.min(a,n);if(i>=0){const v=serialBytes[i],text=String.fromCharCode(...serialBytes.slice(0,i)).replace(/[^\x20-\x7E\r\n]/g,'').trim();serialBytes.splice(0,i+1);if(v===NAK)throw Error(`Bootloader returned NAK${text?`: ${text}`:''}`);return}await wait(5)}throw Error('USART ACK timeout')}
 function updateSerialSelection(){if(serialConnected)return;const cfg=TBSettings.load();selectedUsart=$('usartSelect')?.value||cfg.usart||'USART2';const baud=Number($('serialBaud')?.value||cfg.serialBaud||cfg.baud)||115200;if($('serialSettingsLabel'))$('serialSettingsLabel').textContent=`${selectedUsart} · ${baud} · 8-N-1`;if($('serialConnection'))$('serialConnection').textContent=`Disconnected · ${selectedUsart}`}
 async function refreshSerialPorts(){
  const list=$('serialPortList');if(!list||!('serial'in navigator))return;
  const ports=await navigator.serial.getPorts();list.innerHTML='<option value="">Select permitted adapter…</option>';
  ports.forEach((p,i)=>{const info=p.getInfo?.()||{};const label=[info.usbVendorId?`USB-UART · VID ${info.usbVendorId.toString(16).toUpperCase().padStart(4,'0')}`:'USB-UART adapter',info.usbProductId?`PID ${info.usbProductId.toString(16).toUpperCase().padStart(4,'0')}`:''].filter(Boolean).join(' · ');const o=document.createElement('option');o.value=String(i);o.textContent=`${label} · Adapter ${i+1}`;list.appendChild(o)});
  window._tbSerialPorts=ports;const cfg=TBSettings.load();let match=-1;ports.forEach((p,i)=>{const q=p.getInfo?.()||{};if(cfg.serialVendorId!=null&&cfg.serialProductId!=null&&q.usbVendorId===cfg.serialVendorId&&q.usbProductId===cfg.serialProductId)match=i});if(match>=0&&list)list.value=String(match);if($('connectSavedSerial'))$('connectSavedSerial').disabled=!ports.length;
 }
 async function openSerialPort(port){
  if(!('serial'in navigator))throw Error('Web Serial requires Chrome/Edge on localhost or HTTPS.');
  if(window.TBMQTT?.isConnected?.()||TBSettings.activeLink()==='mqtt')throw Error('MQTT is already connected. Disconnect MQTT first, then connect USART.');
  TBSettings.claimLink('usart');
  try{
   updateSerialSelection();const cfg=TBSettings.load();selectedUsart=$('usartSelect')?.value||cfg.usart||'USART2';const baud=Number($('serialBaud')?.value||cfg.serialBaud||cfg.baud)||115200;
   serialPort=port;const portInfo=serialPort.getInfo?.()||{};if(serialPort.readable||serialPort.writable)throw Error('This adapter is already open in another tab or application. Close other serial monitors and retry.');TBSettings.save({...TBSettings.load(),usart:selectedUsart,serialBaud:String(baud),serialVendorId:portInfo.usbVendorId??null,serialProductId:portInfo.usbProductId??null});await serialPort.open({baudRate:baud,dataBits:8,stopBits:1,parity:'none',flowControl:'none'});
   if(!serialPort.readable||!serialPort.writable)throw Error('USB-UART port did not expose readable/writable streams. Unplug/replug the adapter and retry.');serialReader=serialPort.readable.getReader();serialWriter=serialPort.writable.getWriter();serialConnected=true;serialBytes=[];serialPump();
   const info=serialPort.getInfo?.()||{},id=info.usbVendorId?`VID ${info.usbVendorId.toString(16).toUpperCase()}`:'USB-UART';
   if($('serialConnection')){$('serialConnection').textContent=`Connected · ${id} · ${selectedUsart} · ${baud} 8-N-1`;$('serialConnection').className='status good';}
   if($('connectSerial'))$('connectSerial').disabled=true;if($('connectSavedSerial'))$('connectSavedSerial').disabled=true;if($('refreshSerialPorts'))$('refreshSerialPorts').disabled=true;if($('disconnectSerial'))$('disconnectSerial').disabled=false;if($('testSerialLink'))$('testSerialLink').disabled=false;if($('usartSelect'))$('usartSelect').disabled=true;if($('serialBaud'))$('serialBaud').disabled=true;
   updateUartButton();serialLog(`\n[Connected ${id} · ${selectedUsart} · ${baud} 8-N-1]\n`);
  }catch(e){try{serialWriter?.releaseLock()}catch{}try{serialReader?.releaseLock()}catch{}try{await serialPort?.close()}catch{}serialReader=serialWriter=null;serialPort=null;TBSettings.releaseLink('usart');throw e}
 }
 async function connectSerial(){
  if(!('serial'in navigator))throw Error('Web Serial requires Chrome/Edge on localhost or HTTPS.');
  const port=await navigator.serial.requestPort();await refreshSerialPorts();await openSerialPort(port);
 }
 async function connectSavedSerial(){
  let port=null;const list=$('serialPortList');if(list&&list.value!=='')port=window._tbSerialPorts?.[Number(list.value)];if(!port){const cfg=TBSettings.load(),ports=await navigator.serial.getPorts();port=ports.find(p=>{const q=p.getInfo?.()||{};return cfg.serialVendorId!=null&&cfg.serialProductId!=null&&q.usbVendorId===cfg.serialVendorId&&q.usbProductId===cfg.serialProductId});}if(!port)throw Error('No saved permitted adapter found. Open Connectivity, click Add / authorize adapter, and save the USART profile.');await openSerialPort(port);
 }
 async function disconnectSerial(){serialConnected=false;try{await serialReader?.cancel()}catch{}try{serialWriter?.releaseLock()}catch{}try{serialReader?.releaseLock()}catch{}try{await serialPort?.close()}catch{}serialPort=serialReader=serialWriter=null;TBSettings.releaseLink('usart');if($('serialConnection')){$('serialConnection').textContent='Disconnected';$('serialConnection').className='status muted'}if($('connectSerial'))$('connectSerial').disabled=false;if($('connectSavedSerial'))$('connectSavedSerial').disabled=!(window._tbSerialPorts?.length);if($('refreshSerialPorts'))$('refreshSerialPorts').disabled=false;if($('disconnectSerial'))$('disconnectSerial').disabled=true;if($('testSerialLink'))$('testSerialLink').disabled=true;if($('usartSelect'))$('usartSelect').disabled=false;if($('serialBaud'))$('serialBaud').disabled=false;updateUartButton();updateSerialSelection()}
 async function testSerialLink(){
  if(!serialConnected)throw Error('Connect the USB-UART adapter first.');
  serialBytes.length=0;
  state(`Testing ${selectedUsart} link…`);
  serialLog(`\n[LINK TEST] Probing ${selectedUsart} at ${$('serialBaud')?.value||'115200'} baud…\n`);
  await serialWrite(new TextEncoder().encode('APP_STATUS\r\n'));
  const until=Date.now()+3500;let found='';
  while(Date.now()<until){const raw=String.fromCharCode(...serialBytes);for(const token of ['APPLICATION_READY','BL_READY','BOOTLOADER HELLO','BOOT_MODE_ACTIVATED']){if(raw.includes(token)){found=token;break;}}if(found)break;await wait(20);}
  serialBytes.length=0;
  if(!found){state('MCU response not detected');throw Error(`No MCU response on ${selectedUsart}. Check crossed TX/RX, common GND, 3.3 V TTL, MCU pin mapping, 115200 baud, and reset the board.`)}
  state(`MCU link OK · ${found}`);serialLog(`[LINK TEST PASS] Target replied: ${found} on ${selectedUsart}.\n`);
 }
 async function uartMasterOta(){
  if(busy)return;
  if(!serialConnected)throw Error('Connect the selected USART adapter first.');
  const f=$('uartBinFile').files[0];
  if(!f||!$('uartBinFile').dataset.valid)throw Error('Select a valid USART BIN file.');
  busy=true;$('startUartOta').disabled=true;progress(0);state('Starting USART OTA…');
  try{
   const bytes=new Uint8Array(await f.arrayBuffer()),crc=validateUart(bytes);
   auditBegin(`USART (${selectedUsart})`,f,bytes,crc);
   serialLog(`\n[${selectedUsart}] UART OTA: ${bytes.length} bytes CRC32 0x${crc.toString(16).toUpperCase()}\n`);
   // Never reuse BL_READY/ACK bytes from an earlier transfer. A previous OTA
   // normally ended by jumping back to the application, so request boot mode
   // afresh for every update attempt.
   serialBytes.length=0;
   let alreadyInBootloader=false;
   try{await waitText('BL_READY',1200);alreadyInBootloader=true;}catch(_){/* application is running or bootloader is not in its ready window */}
   if(!alreadyInBootloader){
    serialBytes.length=0;
    state('Requesting bootloader mode…');
    serialLog(`\n[USART] Sending BOOT_MODE_ACTIVATE on ${selectedUsart}. The application will reset into the bootloader.\n`);
    await serialWrite(new TextEncoder().encode('BOOT_MODE_ACTIVATE\r\n'));
    try{await waitText('BL_READY',20000);}catch(e){throw Error(`No BL_READY received on ${selectedUsart}. Check TX/RX/GND, select the wired MCU USART, confirm 115200 baud, and press RESET once. ${e.message}`)}
   }
   // BL_READY is broadcast on both USARTs. Let the final status transmission
   // finish before sending UPD1 so the polling receiver cannot overrun.
   await wait(40);
   serialBytes.length=0;
   const header=new Uint8Array(12),v=new DataView(header.buffer);
   header.set(new TextEncoder().encode('UPD1'),0);v.setUint32(4,bytes.length,true);v.setUint32(8,crc,true);
   await serialWrite(header);await waitAck(30000);
   for(let off=0;off<bytes.length;off+=UART_CHUNK){
    const end=Math.min(off+UART_CHUNK,bytes.length);
    await serialWrite(bytes.slice(off,end));await waitAck(20000);
    progress(Math.floor(end/bytes.length*100),`${Math.floor(end/bytes.length*100)}% · ${end}/${bytes.length} bytes`);
    state(`${selectedUsart} transfer ${Math.floor(end/bytes.length*100)}%`);
   }
   await waitText('IMAGE_VALID',30000);state('USART image validated');progress(100,'100% · IMAGE_VALID received');
   serialLog(`\n[${selectedUsart}] IMAGE_VALID received.\n`);
   auditEnd(`USART (${selectedUsart})`,'SUCCESS','Bootloader replied IMAGE_VALID');
  }catch(e){state('USART OTA failed');serialLog(`\n[USART OTA ERROR] ${e.message}\n`);auditEnd(`USART (${selectedUsart})`,'FAILED',e.message);throw e;}
  finally{busy=false;updateUartButton();}
 }
 async function waitForSlaveResult(timeout){
  const until=Date.now()+timeout;
  while(Date.now()<until){
   const raw=String.fromCharCode(...serialBytes);
   const ok=raw.indexOf('SLAVE_OTA_SUCCESS');
   const err=raw.indexOf('SLAVE_OTA_ERROR:');
   if(err>=0){
    const tail=raw.slice(err);
    const line=tail.split(/\r?\n/,1)[0];
    serialBytes.splice(0,err+line.length);
    throw Error(line||'SLAVE_OTA_ERROR');
   }
   if(ok>=0){serialBytes.splice(0,ok+'SLAVE_OTA_SUCCESS'.length);return true;}
   await wait(20);
  }
  throw Error('Timed out waiting for G0B1 SLAVE_OTA_SUCCESS / SLAVE_OTA_ERROR response.');
}
async function uartSlaveOta(){
  if(busy)return;
  if(!serialConnected)throw Error(`Connect the USB-to-TTL adapter to G0B1 ${selectedUsart} first.`);
  const f=$('uartBinFile').files[0];
  if(!f||!$('uartBinFile').dataset.valid)throw Error('Select a valid F103 slave BIN file.');
  busy=true;$('startUartOta').disabled=true;progress(0);state('Starting F103 slave OTA through G0B1…');
  try{
   const bytes=new Uint8Array(await f.arrayBuffer()),crc=validateUart(bytes);
   if(bytes.length>48*1024)throw Error(`F103 slave image is ${bytes.length} bytes. The current G0B1 relay staging buffer is 48 KiB; select an image no larger than 49,152 bytes.`);
   const rs485Route=$('slaveRs485Route')?.value||'LPUART2';
   auditBegin(`F103 Slave via G0B1 ${rs485Route} RS485`,f,bytes,crc);
   const crcHex=crc.toString(16).toUpperCase().padStart(8,'0');
   serialLog(`\n[F103 SLAVE OTA] PC link G0B1 ${selectedUsart} · RS485 route ${rs485Route} · image ${bytes.length} bytes · CRC32 0x${crcHex}\n`);
   // Never send BOOT_MODE_ACTIVATE in relay mode; that enters the G0B1 bootloader.
   serialBytes.length=0;
   state('Requesting G0B1 slave-relay mode…');
   serialLog(`[F103 SLAVE OTA] Selecting G0B1 ${rs485Route} RS485 route…\n`);
   await serialWrite(new TextEncoder().encode(`SLAVE_OTA_START_${rs485Route}\r\n`));
   await waitText('SLAVE_OTA_READY',15000);
   serialBytes.length=0;
   serialLog('[F103 SLAVE OTA] G0B1 is ready; sending UPD1 image frame.\n');
   const header=new Uint8Array(12),v=new DataView(header.buffer);
   header.set(new TextEncoder().encode('UPD1'),0);
   v.setUint32(4,bytes.length,true);
   v.setUint32(8,crc,true);
   await serialWrite(header);
   for(let off=0;off<bytes.length;off+=UART_CHUNK){
    const end=Math.min(off+UART_CHUNK,bytes.length);
    await serialWrite(bytes.slice(off,end));
    const pct=Math.floor(end/bytes.length*100);
    progress(pct,`${pct}% · ${end}/${bytes.length} bytes`);
    state(`G0B1 forwarding F103 image ${pct}%`);
   }
   state(`G0B1 is programming F103 over ${rs485Route} RS485…`);
   serialLog('\n[F103 SLAVE OTA] Image sent to G0B1. Waiting for the G0B1 relay result…\n');
   await waitForSlaveResult(180000);
   state('F103 slave update successful');
   progress(100,'100% · SLAVE_OTA_SUCCESS received');
   serialLog('[F103 SLAVE OTA] G0B1 confirmed SLAVE_OTA_SUCCESS.\n');
   auditEnd(`F103 Slave via G0B1 ${rs485Route}`,'SUCCESS',`G0B1 confirmed SLAVE_OTA_SUCCESS after forwarding over ${rs485Route} RS485`);
  }catch(e){
   state('F103 slave OTA failed');
   serialLog(`\n[F103 SLAVE OTA ERROR] ${e.message}\n`);
   auditEnd(`F103 Slave via G0B1 ${$('slaveRs485Route')?.value||'LPUART2'}`,'FAILED',e.message);
   throw e;
  }finally{busy=false;updateUartButton();}
}
// ---------------------------------------------------------------------------
// Addressed F103 slave update through the G0B1 bootloader (RS485 USART3).
// PC -> "SLV2"+len+crc32+slaveMask32, image in 256-byte ACKed chunks. The G0B1
// bootloader then flashes every selected slave by DIP address and reports
// "SLAVE n START / OK / FAIL:<reason>" and finally SLAVE_OTA_SUCCESS/ERROR.
// ---------------------------------------------------------------------------
const SLAVE_ADDRS=Array.from({length:16},(_,i)=>i+1);
const SLAVE_FAIL_TEXT={SLAVE_FLASH_DISABLED:'this slave is locked (SL_ENABLE_FLASH_UPDATE = 0 in its sl_config.h)',NO_RESPONSE:'no answer on the RS485 bus (check DIP address, A/B wiring, power, DE/RE)',ENTER_BOOT_FAILED:'the application did not reboot into its bootloader',BEGIN_FAILED:'the slave could not erase its staging bank',DATA_FAILED:'a data block was not acknowledged',END_FAILED:'the slave rejected the image (CRC / vector / copy error)',VERIFY_FAILED:'the new application did not report the expected CRC and length'};
const slaveChip=a=>document.querySelector(`.slave-chip[data-addr="${a}"]`);
// Route byte understood by the G0B1 bootloader: 2 = LPUART2 (PB6/PB7, DE PB5), 3 = USART3 (PD8/PD9, DE PB2).
const slaveRouteName=()=>$('slaveRs485Route')?.value==='LPUART2'?'LPUART2':'USART3';
const slaveRouteByte=()=>slaveRouteName()==='LPUART2'?2:3;
// Translates the master's SLAVE_BUS counters into a wiring hint.
function explainBusInfo(line){
  const m=/SLAVE_BUS route=(\w+) baud=(\d+) tx=(\d+) tx_err=(\d+) echo_bytes=(\d+) rx_bytes=(\d+) rx_frames=(\d+) rx_err=(\d+)/.exec(line);
  if(!m)return;
  const [,route,,tx,txErr,echo,rxB,rxF,rxE]=m.map((x,i)=>i>2?Number(x):x);
  let hint;
  if(txErr>0)hint=`the G0B1 ${route} transmitter reported errors.`;
  else if(rxF>0)hint=`frames were received on ${route}; the slaves that answered are listed above.`;
  else if(rxB>0||rxE>0)hint=`bytes arrive on ${route} but no valid frame: check baud rate on both sides, A/B polarity, termination and bias resistors.`;
  else if(echo>0)hint=`the G0B1 reads back its own frames on ${route} (/RE not tied to DE?) but no slave answered.`;
  else hint=`${tx} frames were sent on ${route} and nothing came back. Check: the RS485 route is the one wired to the slaves (try the other route), the slaves run the new SLAVE_MASTER bootloader, DIP codes are unique (0000=slave 1, 1111=slave 16), A/B are not swapped, slave DE/RE on PA8.`;
  serialLog(`[RS485 DIAGNOSTIC] ${hint}\n`);
}
function setSlaveChip(a,cls){const c=slaveChip(a);if(!c)return;c.classList.remove('running','ok','fail');if(cls)c.classList.add(cls)}
function clearSlaveResults(){SLAVE_ADDRS.forEach(a=>setSlaveChip(a,null))}
function slaveTargets(){return SLAVE_ADDRS.filter(a=>slaveMask&(1<<a))}
function renderSlaveSelection(){
  let m=0;
  document.querySelectorAll('.slave-chip input').forEach(i=>{const a=Number(i.value);slaveChip(a)?.classList.toggle('selected',i.checked);if(i.checked)m|=1<<a});
  slaveMask=m;
  const list=slaveTargets();
  if($('slaveSelectedLabel'))$('slaveSelectedLabel').textContent=list.length?`Slave ${list.join(', ')} · mask 0x${m.toString(16).toUpperCase().padStart(8,'0')}`:'None selected';
  TBSettings.save({...TBSettings.load(),slaveMask:m});
  updateUartTargetMode();updateUartButton();
}
function buildSlaveGrid(){
  const grid=$('slaveGrid');if(!grid||grid.children.length)return;
  const saved=Number(TBSettings.load().slaveMask)||0;
  for(const a of SLAVE_ADDRS){
   const label=document.createElement('label');label.className='slave-chip';label.dataset.addr=String(a);label.title=`DIP address ${a}`;
   const input=document.createElement('input');input.type='checkbox';input.value=String(a);input.checked=!!(saved&(1<<a));
   const text=document.createElement('span');text.textContent=`Slave ${a}`;
   label.append(input,text);input.addEventListener('change',renderSlaveSelection);grid.appendChild(label);
  }
  renderSlaveSelection();
}
function setSlaveSelection(mask){document.querySelectorAll('.slave-chip input').forEach(i=>{i.checked=!!(mask&(1<<Number(i.value)))});renderSlaveSelection()}
async function waitQuiet(ms,max){
  const end=Date.now()+max;let last=serialBytes.length,since=Date.now();
  while(Date.now()<end){await wait(10);if(serialBytes.length!==last){last=serialBytes.length;since=Date.now()}else if(Date.now()-since>=ms)return}
}
// Brings the G0B1 into its bootloader listen window (same handshake as the master update).
async function enterMasterBootloader(){
  serialBytes.length=0;
  let ready=false;
  try{await waitText('BL_READY',1200);ready=true}catch(_){/* application running */}
  if(!ready){
   serialBytes.length=0;state('Requesting bootloader mode…');
   serialLog(`\n[USART] Sending BOOT_MODE_ACTIVATE on ${selectedUsart}. The G0B1 application will reset into its bootloader.\n`);
   await serialWrite(new TextEncoder().encode('BOOT_MODE_ACTIVATE\r\n'));
   try{await waitText('BL_READY',20000)}catch(e){throw Error(`No BL_READY received on ${selectedUsart}. Check TX/RX/GND, select the wired MCU USART, confirm 115200 baud, and press RESET once. ${e.message}`)}
  }
  // The bootloader cannot receive while it transmits BL_READY / HELLO: wait for a quiet line.
  await waitQuiet(80,2500);
  serialBytes.length=0;
}
// Consumes text lines from the serial buffer until one starts with a stop prefix.
async function readSlaveLines(stops,timeout,onLine){
  const until=Date.now()+timeout;
  while(Date.now()<until){
   const i=serialBytes.indexOf(10);
   if(i<0){await wait(15);continue}
   const line=String.fromCharCode(...serialBytes.splice(0,i+1)).replace(/[^\x20-\x7E]/g,'').trim();
   if(!line)continue;
   if(line.startsWith('SLAVE_BUS '))explainBusInfo(line);
   onLine?.(line);
   if(stops.some(s=>line.startsWith(s)))return line;
  }
  throw Error('Timed out waiting for the G0B1 bootloader response.');
}
async function slaveScan(){
  if(busy)return;
  if(!serialConnected)throw Error(`Connect the USB-to-TTL adapter to G0B1 ${selectedUsart} first.`);
  busy=true;updateUartButton();state('Scanning the RS485 bus…');
  try{
   await enterMasterBootloader();
   SLAVE_ADDRS.forEach(a=>{const c=slaveChip(a);if(c){c.classList.remove('present','running','ok','fail');c.title=`DIP address ${a}`}});
   serialLog(`\n[SLAVE SCAN] Pinging slave addresses 1–16 on G0B1 ${slaveRouteName()} RS485…\n`);
   await serialWrite(new Uint8Array([0x53,0x43,0x41,0x4E,slaveRouteByte()])); // "SCAN"+route
   let found=0;
   await readSlaveLines(['SLAVE_SCAN_DONE'],30000,line=>{
    const m=/^SLAVE_SCAN addr=(\d+) mode=(\w+) crc=([0-9A-F]+) len=(\d+)/.exec(line);
    if(!m)return;
    const a=Number(m[1]),c=slaveChip(a);found|=1<<a;
    if(c){c.classList.add('present');c.title=`Slave ${a} · ${m[2]==='APP'?'application':'bootloader'} · CRC 0x${m[3]} · ${Number(m[4]).toLocaleString()} bytes`}
   });
   setSlaveSelection(found);
   const n=slaveTargets().length;
   state(n?`Scan complete · ${n} slave(s) found`:'Scan complete · no slave answered');
   serialLog(n?`[SLAVE SCAN] ${n} slave(s) answered: ${slaveTargets().join(', ')}.\n`:'[SLAVE SCAN] No slave answered. Check DIP addresses, A/B wiring, power and termination.\n');
  }catch(e){state('Slave scan failed');serialLog(`\n[SLAVE SCAN ERROR] ${e.message}\n`);throw e}
  finally{busy=false;updateUartButton()}
}
async function uartSlaveBusOta(){
  if(busy)return;
  if(!serialConnected)throw Error(`Connect the USB-to-TTL adapter to G0B1 ${selectedUsart} first.`);
  const f=$('uartBinFile').files[0];
  if(!f||!$('uartBinFile').dataset.valid)throw Error('Select a valid F103 slave BIN file.');
  const targets=slaveTargets();
  if(!targets.length)throw Error('Select at least one slave address.');
  busy=true;updateUartButton();progress(0);clearSlaveResults();state('Starting F103 slave update through the G0B1 bootloader…');
  const method=`F103 Slaves ${targets.join(',')} via G0B1 bootloader (RS485 ${slaveRouteName()})`;
  const ok=[],failed=[];
  try{
   const bytes=new Uint8Array(await f.arrayBuffer()),crc=validateUart(bytes);
   auditBegin(method,f,bytes,crc);
   const crcHex=crc.toString(16).toUpperCase().padStart(8,'0');
   serialLog(`\n[F103 SLAVE OTA] PC link G0B1 ${selectedUsart} · RS485 route ${slaveRouteName()} · slaves ${targets.join(', ')} · image ${bytes.length} bytes · CRC32 0x${crcHex}\n`);
   await enterMasterBootloader();
   const header=new Uint8Array(17),v=new DataView(header.buffer);
   header.set(new TextEncoder().encode('SLV2'),0);v.setUint32(4,bytes.length,true);v.setUint32(8,crc,true);v.setUint32(12,slaveMask,true);header[16]=slaveRouteByte();
   state('Sending slave image header…');
   await serialWrite(header);await waitAck(8000);
   for(let off=0;off<bytes.length;off+=UART_CHUNK){
    const end=Math.min(off+UART_CHUNK,bytes.length),pct=Math.floor(end/bytes.length*100);
    await serialWrite(bytes.slice(off,end));await waitAck(20000);
    progress(Math.floor(pct*0.2),`Upload to G0B1 · ${pct}% · ${end}/${bytes.length} bytes`);
    state(`Uploading image to G0B1 ${pct}%`);
   }
   serialLog('\n[F103 SLAVE OTA] Image stored in the G0B1. It now flashes the selected slaves one by one…\n');
   state('G0B1 is flashing the slaves over RS485…');
   let done=0;
   const last=await readSlaveLines(['SLAVE_OTA_SUCCESS','SLAVE_OTA_ERROR'],90000+targets.length*90000,line=>{
    let m;
    if((m=/^SLAVE (\d+) START$/.exec(line))){setSlaveChip(Number(m[1]),'running');state(`Slave ${m[1]}: updating (${done+1}/${targets.length})`)}
    else if((m=/^SLAVE_PROGRESS addr=(\d+) pct=(\d+)/.exec(line))){const p=Number(m[2]),all=20+80*(done+p/100)/targets.length;progress(Math.floor(all),`Slave ${m[1]} · ${p}% · ${done+1}/${targets.length}`)}
    else if((m=/^SLAVE (\d+) OK$/.exec(line))){setSlaveChip(Number(m[1]),'ok');ok.push(Number(m[1]));done++;progress(Math.floor(20+80*done/targets.length),`${done}/${targets.length} slave(s) updated`)}
    else if((m=/^SLAVE (\d+) FAIL:(\w+)/.exec(line))){setSlaveChip(Number(m[1]),'fail');failed.push(Number(m[1]));done++;serialLog(`[F103 SLAVE OTA] Slave ${m[1]} failed: ${SLAVE_FAIL_TEXT[m[2]]||m[2]}.\n`)}
   });
   if(!last.startsWith('SLAVE_OTA_SUCCESS'))throw Error(`${last}${failed.length?` · failed slave(s): ${failed.join(', ')}`:''}`);
   state(`${ok.length} slave(s) updated`);progress(100,`100% · ${ok.length} slave(s) confirmed`);
   serialLog(`[F103 SLAVE OTA] SLAVE_OTA_SUCCESS: slave(s) ${ok.join(', ')} flashed and running the new application.\n`);
   auditEnd(method,'SUCCESS',`Slaves ${ok.join(',')} reported the new image CRC after flashing`);
  }catch(e){
   state('F103 slave OTA failed');
   serialLog(`\n[F103 SLAVE OTA ERROR] ${e.message}\n`);
   auditEnd(method,'FAILED',e.message);
   throw e;
  }finally{busy=false;updateUartButton()}
}
async function uartOta(){
  const mode=$('uartTargetMode')?.value||'slave';
  if(mode==='slavebus')return uartSlaveBusOta();
  if(mode==='slave')return uartSlaveOta();
  return uartMasterOta();
}
function updateUartTargetMode(){
  const bus=$('uartTargetMode')?.value==='slavebus';
  const slave=$('uartTargetMode')?.value==='slave'; // legacy relay through the G0B1 application
  const route=$('slaveRs485Route')?.value||'LPUART2';
  const busCount=slaveMask?SLAVE_ADDRS.filter(a=>slaveMask&(1<<a)).length:0;
  if($('slaveBusPanel'))$('slaveBusPanel').hidden=!bus;
  const routeText=route==='USART3'?'G0B1 USART3 (PD8/PD9, DE/RE PB2)':'G0B1 LPUART2 (PB6/PB7, DE/RE PB5)';
  const desc=$('uartTargetDescription'),transfer=$('uartTransferDescription'),button=$('startUartOta');
  const routeField=$('slaveRs485RouteField');
  if(routeField)routeField.hidden=!(slave||bus);
  if(desc)desc.textContent=bus
   ?`PC connects to G0B1 ${selectedUsart}. The G0B1 bootloader keeps the image and flashes each selected F103 slave over ${routeText} RS485. Every slave answers only to its own DIP-switch address.`
   :slave
   ?`PC connects to G0B1 ${selectedUsart}. The G0B1 receives the image, then programs the F103 slave through ${routeText} ↔ F103 USART1 RS485.`
   :`PC USB-to-TTL connects to G0B1 ${selectedUsart} (${selectedUsart==='USART1'?'PA9/PA10':'PA2/PA3'}). The bootloader receives and installs the G0B1 application using UPD1.`;
  if(transfer)transfer.textContent=bus
   ?'Addressed OTA: SLV2 header (32-bit mask, slaves 1–16) → image → per slave PING / ENTER_BOOT / BEGIN / DATA / END → final result.'
   :slave
   ?`Relay OTA: SLAVE_OTA_START_${route} → SLAVE_OTA_READY → UPD1 image → final SLAVE_OTA_SUCCESS / SLAVE_OTA_ERROR.`
   :'UPD1 direct serial bootloader transfer to the G0B1 master.';
  if(button)button.textContent=bus?(busCount?`Flash ${busCount} slave${busCount>1?'s':''}`:'Select slaves to flash'):slave?`Start F103 OTA via ${route}`:'Start master OTA';
  if($('serialSettingsLabel'))$('serialSettingsLabel').textContent=`G0B1 ${selectedUsart} · ${$('serialBaud')?.value||'115200'} · 8-N-1`;
}
document.addEventListener('DOMContentLoaded',()=>{
  $('mqttBinFile')?.addEventListener('change',()=>loadBin('mqtt'));$('uartBinFile')?.addEventListener('change',()=>loadBin('uart'));
  const savedCfg=TBSettings.load();if($('usartSelect'))$('usartSelect').value=savedCfg.usart||'USART2';if($('serialBaud'))$('serialBaud').value=savedCfg.serialBaud||savedCfg.baud||'115200';applyUartProfile();$('usartSelect')?.addEventListener('change',()=>{TBSettings.save({...TBSettings.load(),usart:$('usartSelect').value});updateSerialSelection();updateUartTargetMode()});$('serialBaud')?.addEventListener('change',updateSerialSelection);$('saveSerialProfile')?.addEventListener('click',()=>{TBSettings.save({...TBSettings.load(),usart:$('usartSelect').value,serialBaud:$('serialBaud').value});updateSerialSelection();tbToast('USART profile saved')});updateSerialSelection();updateUartTargetMode();$('uartTargetMode')?.addEventListener('change',()=>{updateUartTargetMode();if($('uartBinFile')?.files?.length)loadBin('uart')});$('slaveRs485Route')?.addEventListener('change',updateUartTargetMode);buildSlaveGrid();$('uartTargetMode')?.addEventListener('change',updateUartButton);$('slaveSelectAll')?.addEventListener('click',()=>setSlaveSelection(0x0001FFFE));$('slaveSelectNone')?.addEventListener('click',()=>setSlaveSelection(0));$('slaveScan')?.addEventListener('click',()=>slaveScan().catch(e=>tbToast(e.message)));refreshSerialPorts().catch(()=>{});
  $('connectSerial')?.addEventListener('click',()=>connectSerial().catch(e=>tbToast(e.message)));$('connectSavedSerial')?.addEventListener('click',()=>connectSavedSerial().catch(e=>tbToast(e.message)));$('refreshSerialPorts')?.addEventListener('click',()=>refreshSerialPorts().catch(e=>tbToast(e.message)));$('disconnectSerial')?.addEventListener('click',disconnectSerial);$('testSerialLink')?.addEventListener('click',()=>testSerialLink().catch(e=>tbToast(e.message)));$('startUartOta')?.addEventListener('click',()=>uartOta().catch(e=>tbToast(e.message)));$('startMqttOta')?.addEventListener('click',()=>mqttOta().catch(e=>tbToast(e.message)));
  if($('mqttConnect')){$('mqttConnect').addEventListener('click',()=>setTimeout(()=>setReady(mqttReady),500));$('mqttDisconnect')?.addEventListener('click',()=>setReady(false));}
  if($('mqttReadyState'))document.addEventListener('tb:mqtt-state',e=>{if(!e.detail.connected)setReady(false);else setReady(mqttReady)});
  if($('mqttReadyState'))document.addEventListener('tb:mqtt-message',e=>{const v=String(e.detail.value||'').trim();if(v==='OTA_READY'){setReady(true);state('Device ready · OTA update enabled');TBLog.write('Device OTA_READY received. Update button enabled.')}else if(v==='OTA_FAILED'){setReady(false);state('Device reported OTA_FAILED')} });
  updateUartButton();if($('mqttReadyState'))setReady(false);$('clearLog')?.addEventListener('click',()=>{const a=$('log');if(a)a.textContent='Console cleared.';const b=$('uartLiveConsole');if(b)b.textContent='Console cleared.'});
  
 });
 window.addEventListener('beforeunload',()=>{if(serialConnected){try{serialReader?.cancel()}catch{}try{serialWriter?.releaseLock()}catch{}try{serialReader?.releaseLock()}catch{}try{serialPort?.close()}catch{}TBSettings.releaseLink('usart')}});
})();
