/* Presentation only: no session, tokens or authentication decisions. */
(()=> {
 const allowed=value=>['light','dark','system'].includes(value);
 const root=document.documentElement;
 // Provider pages always use the approved dark shell. Never overwrite the
 // separate authenticated application's stored appearance preference.
 if(root.classList?.contains('login-pf')){
  root.classList.add('pf-v5-theme-dark');root.style.colorScheme='dark';return;
 }
 const media=matchMedia('(prefers-color-scheme: dark)');
 let preference='system';
 try {
  const saved=localStorage.getItem('screen-track.theme');if(allowed(saved))preference=saved;
  }catch{/* Optional local preference storage. */}
 try {
  const cookie=document.cookie.split('; ').find(v=>v.startsWith('screen_track_presentation_theme='))?.split('=')[1];
  if(allowed(cookie))preference=cookie;
 }catch{/* Presentation storage is optional. */}
 const fragment=new URLSearchParams(location.hash.slice(1));
 const incoming=fragment.get('app_theme');
 if(allowed(incoming)){preference=incoming;fragment.delete('app_theme');history.replaceState(null,'',location.pathname+location.search+(fragment.size?'#'+fragment:''));}
 function apply(value){
  if(!allowed(value))return;
  preference=value;root.dataset.themePreference=value;root.dataset.theme=value==='system'?(media.matches?'dark':'light'):value;
  try{localStorage.setItem('screen-track.theme',value);}catch{/* Optional. */}
  try{document.cookie='screen_track_presentation_theme='+value+'; Path=/; Max-Age=31536000; SameSite=Lax'+(location.protocol==='https:'?'; Secure':'');}catch{/* Optional presentation cookie. */}
  document.querySelectorAll('[data-account-theme]').forEach(el=>{el.value=value});
  document.querySelectorAll('#back-to-app').forEach(link=>{const url=new URL(link.href);url.hash='app_theme='+value;link.href=url.href});
 }
 apply(preference);
 media.addEventListener('change',()=>apply(preference));
 document.addEventListener('screen-track-theme',event=>apply(event.detail));
 document.addEventListener('DOMContentLoaded',()=>{
  apply(preference);
  document.querySelectorAll('[data-account-theme]').forEach(el=>{el.value=preference;el.addEventListener('change',()=>apply(el.value));});
 });
})();
