
document.addEventListener('DOMContentLoaded',()=>{
 const c=TBSettings.load(),$=id=>document.getElementById(id);
 const main=document.querySelector('.main');if(main){const panels=[...main.querySelectorAll(':scope > .panel')];if(panels.length){const grid=document.createElement('div');grid.className='dashboard-panels';panels[0].before(grid);panels.forEach(x=>grid.appendChild(x));}}
 $('brokerCard').textContent=`${c.scheme.toUpperCase()} · ${c.host}`;
 $('deviceCard').textContent=c.deviceId;$('deviceSub').textContent=`RX: ${c.rxTopic}`;
 $('topicPreview').textContent=c.rxTopic;
 $('mqttUrlPreview').textContent=`${c.scheme}://${c.host}:${c.port}${c.path}`;
 document.addEventListener('tb:mqtt-state',e=>{$('mqttCard').textContent=e.detail.connected?'Connected':'Offline'});
});
