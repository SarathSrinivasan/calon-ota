
(() => {
 const CFG=()=>TBSettings.load();
 let client=null, connected=false, subscribed=false, queue=[], connecting=null;
 const $=id=>document.getElementById(id);
 const url=()=>{const c=CFG();let path=c.path||'/mqtt';if(!path.startsWith('/'))path='/'+path;return `${c.scheme}://${c.host}:${c.port}${path}`};
 /* MQTT topic filter match: "+" = one level, "#" = this level and everything below */
 function topicMatches(filter,topic){
  if(!filter)return false;if(filter===topic)return true;
  const f=String(filter).split('/'),t=String(topic).split('/');
  for(let i=0;i<f.length;i++){
   if(f[i]==='#')return true;
   if(i>=t.length)return false;
   if(f[i]!=='+'&&f[i]!==t[i])return false;
  }
  return f.length===t.length;
 }
 const hasWildcard=s=>/[+#]/.test(String(s||''));
 const emit=msg=>{window.TBLog?.write(msg);document.dispatchEvent(new CustomEvent('tb:mqtt-log',{detail:msg}))};
 function setStatus(text,ok=false){connected=ok;for(const id of ['mqttConnection','mqttHeaderStatus']){const e=$(id);if(e){e.textContent=id==='mqttHeaderStatus'?`Wireless · ${text.toLowerCase()}`:text;e.className='status '+(ok?'good':'muted')}};const d=$('mqttDot');if(d)d.className='dot '+(ok?'good':'');document.dispatchEvent(new CustomEvent('tb:mqtt-state',{detail:{connected,text}}))}
 async function connect(){
  if(typeof mqtt==='undefined')throw Error('The wireless library did not load. Check that the assets/vendor folder is present.');
  if(connected&&client?.connected&&subscribed)return;
  if(connecting)return connecting;
  const c=CFG();if(!c.host||!c.port||!c.path)throw Error('Broker host, WebSocket port and path are required.');
  TBSettings.claimLink('wireless');
  connecting=(async()=>{
   if(client){try{client.end(true)}catch{}client=null}
   queue=[];subscribed=false;setStatus('Connecting…');
   const cid=(c.clientId||'TESTING_BOOTLOADER').replace(/[^A-Za-z0-9_-]/g,'_').slice(0,80)+'_'+Math.random().toString(36).slice(2,8);
   const opts={clientId:cid,clean:!!c.clean,connectTimeout:15000,keepalive:Math.max(10,Number(c.keepalive)||30),reconnectPeriod:0,protocolVersion:4,resubscribe:false};
   if(c.username)opts.username=c.username;if(c.password)opts.password=c.password;
   const thisClient=mqtt.connect(url(),opts);client=thisClient;
   await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Connection timeout. Verify WebSocket port/path, TLS and broker ACL.')),17000);
    thisClient.once('connect',()=>{clearTimeout(timer);resolve()});
    thisClient.once('error',e=>{clearTimeout(timer);reject(e)});
   });
   await new Promise((resolve,reject)=>thisClient.subscribe(c.statusTopic,{qos:Number(c.qos)||1},(err,granted)=>{
    if(err)return reject(err);
    if(!granted||!granted.length)return reject(Error('Broker did not grant status-topic subscription.'));
    subscribed=true;setStatus('Connected',true);
    emit(`Wireless link connected ${url()} | client ${cid} | listening on ${c.statusTopic}`);
    resolve();
   }));
   thisClient.on('message',(topic,payload)=>{
    const val=payload.toString();if(!topicMatches(c.statusTopic,topic))return;   // + and # wildcards work
    queue.push({topic,value:val,time:Date.now()});if(queue.length>200)queue.shift();
    document.dispatchEvent(new CustomEvent('tb:mqtt-message',{detail:{topic,value:val,time:Date.now()}}));
    emit(`[DEVICE ${topic}] ${val}`);
   });
   thisClient.on('error',e=>{emit(`Wireless link error: ${e.message}`);setStatus('Link error')});
   thisClient.on('close',()=>{subscribed=false;TBSettings.releaseLink('wireless');setStatus('Disconnected');emit('Wireless link closed')});
   thisClient.on('offline',()=>{subscribed=false;setStatus('Offline')});
  })();
  try{return await connecting}catch(e){TBSettings.releaseLink('wireless');throw e}finally{connecting=null}
 }
 function disconnect(){if(client){const c=client;client=null;connected=false;subscribed=false;c.end(true)}TBSettings.releaseLink('wireless');setStatus('Not connected');emit('Wireless link disconnected by the user')}
 async function publish(payload,topicOverride){
  if(!connected||!client?.connected||!subscribed)throw Error('Connect the wireless link first.');
  const c=CFG();
  const topic=topicOverride||c.rxTopic;
  /* a topic with + or # can only be listened to, never published to */
  if(!topic||hasWildcard(topic))throw Error(`The publish topic "${topic||''}" cannot contain + or #. On Devices & profiles set the Publish topic to one exact topic, e.g. calon/${c.deviceId}/ota/rx`);
  await new Promise((resolve,reject)=>client.publish(topic,payload,{qos:Number(c.qos)||1,retain:false},e=>e?reject(e):resolve()));
 }
 function drain(){const q=queue;queue=[];return q}
 async function waitFor(predicate,timeout=12000){
  const end=Date.now()+timeout;
  while(Date.now()<end){
   const i=queue.findIndex(x=>predicate(x.value));
   if(i>=0){const [m]=queue.splice(i,1);return m.value}
   if(!connected)throw Error('The wireless link was lost while waiting for the device.');
   await new Promise(r=>setTimeout(r,40));
  }
  throw Error('Device acknowledgement timeout.');
 }
 window.TBMQTT={connect,disconnect,publish,waitFor,drain,isConnected:()=>connected&&subscribed,url};
 window.addEventListener('beforeunload',()=>{try{client?.end(true)}catch{}TBSettings.releaseLink('wireless')});
 document.addEventListener('DOMContentLoaded',()=>{
  $('mqttConnect')?.addEventListener('click',()=>connect().catch(e=>{emit('CONNECT ERROR: '+e.message);setStatus('Connection failed');window.tbToast?.(e.message)}));
  $('mqttDisconnect')?.addEventListener('click',disconnect);
  $('mqttUrlPreview')&&($('mqttUrlPreview').textContent=url());
 });
})();
