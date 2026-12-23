
(() => {
 const KEY='testingBootloader.settings.v2', THEME='testingBootloader.theme';
 const defaults={scheme:'wss',host:'broker.hivemq.com',port:'8884',path:'/mqtt',username:'',password:'',clientId:'TESTING_BOOTLOADER_WEB',deviceId:'STM32G0B1_OTA_001',rxTopic:'ota/stm32g0b1/STM32G0B1_OTA_001/rx',statusTopic:'ota/stm32g0b1/STM32G0B1_OTA_001/status',qos:'1',keepalive:'30',clean:true,baud:'115200',usart:'USART2',serialBaud:'115200',serialVendorId:null,serialProductId:null};
 const load=()=>{try{return {...defaults,...JSON.parse(localStorage.getItem(KEY)||'{}')}}catch{return {...defaults}}};
 const save=s=>localStorage.setItem(KEY,JSON.stringify(s));
 const LINK='testingBootloader.activeLink';
 /* Wired/wireless lock: per browser tab (sessionStorage). A lock left behind
    by a crashed or closed browser can never block the next connection. */
 try{localStorage.removeItem(LINK)}catch{}          // old versions kept it here
 const activeLink=()=>sessionStorage.getItem(LINK)||'';
 const claimLink=kind=>{const current=activeLink();if(current&&current!==kind)throw Error(`${current.toUpperCase()} is already connected. Please disconnect ${current.toUpperCase()} first, then try connecting ${kind.toUpperCase()}.`);sessionStorage.setItem(LINK,kind);return true};
 const releaseLink=kind=>{if(activeLink()===kind)sessionStorage.removeItem(LINK)};
 window.addEventListener('pagehide',()=>{try{sessionStorage.removeItem(LINK)}catch{}});
 const theme=()=>localStorage.getItem(THEME)||'dark';
 document.documentElement.dataset.theme=theme();   // before first paint, no light flash
 const applyTheme=()=>{document.documentElement.dataset.theme=theme();const b=document.querySelector('[data-theme-toggle]');if(b)b.textContent=theme()==='dark'?'☀ Light':'☾ Dark'};
 document.addEventListener('DOMContentLoaded',()=>{
   applyTheme();
   document.querySelector('[data-theme-toggle]')?.addEventListener('click',()=>{localStorage.setItem(THEME,theme()==='dark'?'light':'dark');applyTheme()});
   document.querySelectorAll('[data-active-page]').forEach(a=>{if(a.dataset.activePage===document.body.dataset.page)a.classList.add('active')});
 });
 window.TBSettings={KEY,defaults,load,save,theme,activeLink,claimLink,releaseLink};
})();
