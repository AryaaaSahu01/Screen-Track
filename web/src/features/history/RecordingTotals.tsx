import {useEffect,useState,useSyncExternalStore} from 'react'
import {useRetryDelay} from '../../lib/useRetryDelay'
import {ErrorNotice} from '../../components/Feedback'
import {recorderService} from '../recorder/service'
import {createRecordingApi} from './api'
import {SummaryStore,personalTotal} from './summary'
const api=createRecordingApi()
export function RecordingTotals({accountId,authority,onExpired}:{accountId:string;authority:string;onExpired:()=>void}){
 const [store]=useState(()=>new SummaryStore(api,onExpired)),state=useSyncExternalStore(store.subscribe,store.getSnapshot)
 const device=useSyncExternalStore(recorderService.subscribe,recorderService.getSnapshot)
 const key=JSON.stringify([authority,device.records.filter(e=>e.record.business).map(e=>[e.record.id,e.record.serverFinalized])])
 useEffect(()=>{void store.configure(accountId,key);return()=>store.stop()},[store,accountId,key])
 useEffect(()=>{const refresh=()=>{if(document.visibilityState==='visible')void store.refresh()};window.addEventListener('focus',refresh);return()=>window.removeEventListener('focus',refresh)},[store])
 useEffect(()=>{const refresh=()=>{void store.refresh()};window.addEventListener('screen-track-recordings-changed',refresh);return()=>window.removeEventListener('screen-track-recordings-changed',refresh)},[store,accountId])
 const wait=useRetryDelay(state.error?.retryAt)
 const current=state.accountId===accountId&&state.key===key,localReady=device.accountId===accountId&&device.recordsStatus==='ready'
 const refresh=()=>{void store.refresh();void recorderService.reload()}
 return <section className="recording-totals" aria-label="Recording totals"><div className="section-heading"><h2>Recording totals</h2><button type="button" className="text-button" disabled={state.status==='loading'||wait>0} onClick={refresh}>Refresh totals</button></div><p aria-live="polite">Personal recordings in this profile: <strong>{localReady?personalTotal(device.records,accountId).toLocaleString():device.recordsStatus==='error'?'Unavailable':'Loading…'}</strong></p><p aria-live="polite">Business recordings visible to you: <strong>{!current||state.status==='loading'||state.status==='idle'?'Loading…':state.status==='ready'?state.count!.toLocaleString():'Unavailable'}</strong></p>{current&&state.error&&<ErrorNotice error={state.error} onRetry={()=>void store.refresh()}/>} {device.recordsStatus==='error'&&<p role="alert" className="small muted">Local totals could not be read. Refresh to retry; your encrypted files remain on this device.</p>}<p className="small muted">Completed local personal sessions and finalized business sessions currently authorized by the server. Both counts once; uploads do not change this count.</p></section>
}
