import {isUUID} from '../lib/api.ts'
import {validMonth,validDay} from '../features/history/model.ts'
export type Route={view:'overview'|'recordings'|'people'|'settings'|'join'|'signup';workspace:string|null;month:string|null;date:string|null;recording:string|null;query:string;invalid:string|null}
export function parseRoute(url:URL):Route {
 const p=url.searchParams,workspace=p.get('workspace'),recording=p.get('recording'),date=p.get('date'),month=p.get('month')??date?.slice(0,7)??null
 const invalid=!['/','/recordings','/people','/settings','/join','/signup'].includes(url.pathname)?'This page does not exist.':workspace&&!isUUID(workspace)?'Invalid workspace link.':recording&&!isUUID(recording)?'Invalid recording link.':month&&!validMonth(month)?'Invalid month.':date&&(!validDay(date)||date.slice(0,7)!==month)?'Invalid date.':null
 return {view:({ '/recordings':'recordings','/people':'people','/settings':'settings','/join':'join','/signup':'signup'} as const)[url.pathname as '/recordings']??'overview',workspace:workspace?.toLowerCase()??null,recording:recording?.toLowerCase()??null,month,date,query:(p.get('q')??'').slice(0,200),invalid}
}
export function routeURL(route:Omit<Route,'invalid'>):string {
 const p=new URLSearchParams()
 for(const key of ['workspace','month','date','recording'] as const)if(route[key])p.set(key,route[key]!)
 if(route.query)p.set('q',route.query)
 return (route.view==='overview'?'/':'/'+route.view)+(p.size?'?'+p.toString():'')
}
type HistoryPort={href:()=>string;push:(path:string)=>void;replace:(path:string)=>void;listen:(callback:()=>void)=>()=>void}
export class NavigationStore {
 private state:Route;private listeners=new Set<()=>void>();private remove:(()=>void)|null=null;private port:HistoryPort
 constructor(port:HistoryPort={href:()=>window.location.href,push:p=>window.history.pushState(null,'',p),replace:p=>window.history.replaceState(null,'',p),listen:fn=>{window.addEventListener('popstate',fn);return()=>window.removeEventListener('popstate',fn)}}){
 this.port=port;this.state=parseRoute(new URL(port.href()))}
 start(){if(this.remove)return;this.remove=this.port.listen(this.changed);this.changed()}
 private changed=()=>{this.state=parseRoute(new URL(this.port.href()));this.emit()}
 getSnapshot=()=>this.state
 subscribe=(fn:()=>void)=>{this.listeners.add(fn);return()=>{this.listeners.delete(fn)}}
 private emit(){for(const fn of this.listeners)fn()}
 navigate(route:Route,replace=false){const path=routeURL(route);if(path===new URL(this.port.href()).pathname+new URL(this.port.href()).search)return
 this.port[replace?'replace':'push'](path);this.state=parseRoute(new URL(this.port.href()));this.emit()}
 stop(){this.remove?.();this.remove=null}
}
