export type ThemePreference='light'|'dark'|'system'
type Media={matches:boolean;addEventListener:(name:'change',fn:()=>void)=>void;removeEventListener:(name:'change',fn:()=>void)=>void}
export class ThemeStore {
 private state:{preference:ThemePreference;resolved:'light'|'dark'};private listeners=new Set<()=>void>()
 private listening=false
 private storage:Pick<Storage,'getItem'|'setItem'>|undefined;private media:Media
 constructor(storage:Pick<Storage,'getItem'|'setItem'>|undefined,media:Media){
 this.storage=storage;this.media=media;let preference:ThemePreference='system'
 try{const saved=storage?.getItem('screen-track.theme');if(saved==='light'||saved==='dark'||saved==='system')preference=saved}catch{/* Optional preference storage. */}
 if(typeof document!=='undefined'){const bridged=document.documentElement.dataset.themePreference;if(bridged==='light'||bridged==='dark'||bridged==='system')preference=bridged}
 this.state={preference,resolved:preference==='system'?(media.matches?'dark':'light'):preference}}
 start(){if(this.listening)return;this.listening=true;this.media.addEventListener('change',this.changed);this.changed()}
 getSnapshot=()=>this.state
 subscribe=(fn:()=>void)=>{this.listeners.add(fn);return()=>{this.listeners.delete(fn)}}
 private changed=()=>{const resolved=this.state.preference==='system'?(this.media.matches?'dark':'light'):this.state.preference
 if(resolved!==this.state.resolved){this.state={...this.state,resolved};for(const fn of this.listeners)fn()}}
 set(preference:ThemePreference){if(typeof document!=='undefined')document.dispatchEvent(new CustomEvent('screen-track-theme',{detail:preference}));this.state={preference,resolved:preference==='system'?(this.media.matches?'dark':'light'):preference}
 try{this.storage?.setItem('screen-track.theme',preference)}catch{/* Rendering must not require storage. */}
 for(const fn of this.listeners)fn()}
 stop(){if(this.listening)this.media.removeEventListener('change',this.changed);this.listening=false}
}
