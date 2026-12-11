import {useEffect,useRef,useState,useSyncExternalStore} from 'react'
import type {Workspace} from '../../lib/api'
import {asApiError,isCancelled} from '../../lib/api'
import {ErrorNotice,LoadingFeedback} from '../../components/Feedback'
import type {NavigationStore,Route} from '../../app/navigation'
import {routeURL} from '../../app/navigation'
import {createRecordingApi} from './api'
import type {EncryptionInfo} from './api'
import {HistoryStore} from './history'
import {Calendar} from './Calendar'
import {dayInZone,duration,localCounts,mergeRecordings,modeName,recordName,visibleRecordings} from './model'
import type {RecordingRow} from './model'
import {recorderService} from '../recorder/service'
import {localRepository} from '../recorder/storage'
import {kinds} from '../recorder/types'
import type {Kind} from '../recorder/crypto'
import {DeviceOptions,Playback,RecordingActions} from '../recorder/RecorderPanel'
export function ViewLink({route,navigation,children,className}:{route:Route;navigation:NavigationStore;children:React.ReactNode;className?:string}){
 return <a href={routeURL(route)} className={className} aria-current={className?.includes('current')?'page':undefined} onClick={e=>{if(!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&!e.altKey&&e.button===0){e.preventDefault();navigation.navigate(route)}}}>{children}</a>
}
const api=createRecordingApi()
export function RecordingHistory({accountId,workspace,route,navigation,onExpired,children}:{accountId:string;workspace:Workspace;route:Route;navigation:NavigationStore;onExpired:()=>void;children?:React.ReactNode}){
 const [store]=useState(()=>new HistoryStore(api,{onExpired})),state=useSyncExternalStore(store.subscribe,store.getSnapshot)
 const device=useSyncExternalStore(recorderService.subscribe,recorderService.getSnapshot)
 const month=route.month??dayInZone(new Date().toISOString(),workspace.time_zone).slice(0,7),recent=route.view==='overview'&&!route.recording
 useEffect(()=>{void store.configure({accountId,workspace,month,date:route.date,recent})},[store,accountId,workspace,month,route.date,recent])
 useEffect(()=>()=>store.stop(),[store])
 useEffect(()=>{const refresh=()=>{void store.refresh()};window.addEventListener('screen-track-recordings-changed',refresh);return()=>window.removeEventListener('screen-track-recordings-changed',refresh)},[store,accountId,workspace.id])
 useEffect(()=>{recorderService.closePlayback();return()=>recorderService.closePlayback()},[accountId,workspace.id,workspace.role,route.view,route.recording,state.generation])
 const current=state.scope?.accountId===accountId&&state.scope.workspace.id===workspace.id&&state.scope.workspace.role===workspace.role&&state.scope.month===month&&state.scope.date===route.date&&state.scope.recent===recent
 useEffect(()=>{if(route.recording&&current)void store.open(route.recording)},[store,route.recording,current,state.generation])
 const locals=device.accountId===accountId?device.records:[]
 useEffect(()=>{if(workspace.kind==='business'&&state.detail.status==='loading')recorderService.closePlayback()},[workspace.kind,state.detail.status])
 const server=current?state.page.items.filter(r=>!route.recording||r.id!==route.recording):[]
 const detailServer=current&&state.detail.item?.id===route.recording?state.detail.item:null
 const rows=mergeRecordings(accountId,workspace,locals,detailServer?[...server,detailServer]:server)
 const filtered=visibleRecordings(rows,{month:recent?null:month,date:route.date,query:route.query,timeZone:workspace.time_zone})
 const display=recent?filtered.slice(0,6):filtered
 const row=route.recording?rows.find(r=>r.id===route.recording):undefined
 const detailHeading=useRef<HTMLHeadingElement>(null)
 useEffect(()=>{if(route.recording)detailHeading.current?.focus()},[route.recording,row?.id])
 const page=current?state.page:null,calendar=current?state.calendar:null
 const counts=workspace.kind==='personal'?localCounts(locals,accountId,workspace,month):Object.fromEntries((calendar?.data?.days??[]).map(d=>[d.day,d.sessions]))
 const go=(update:Partial<Route>)=>navigation.navigate({...navigation.getSnapshot(),...update,invalid:null})
 const fresh=()=>{go({view:'overview',recording:null});setTimeout(()=>document.getElementById('recording-mode')?.focus(),0)}
 return <>
  {route.recording?<section className="recording-detail">
   <ViewLink route={{...route,recording:null}} navigation={navigation}>← Back to {route.view==='overview'?'overview':'recordings'}</ViewLink>
   {workspace.kind==='business'&&(!current||state.detail.status==='loading')&&<LoadingFeedback>Checking recording access…</LoadingFeedback>}
   {workspace.kind==='business'&&current&&state.detail.error&&<ErrorNotice error={state.detail.error} onRetry={()=>void store.open(route.recording!)} />}
   {row?<><h1 ref={detailHeading} tabIndex={-1}>{recordName(row,workspace.time_zone)}</h1><p className="muted">{workspace.name} · {modeName(row.mode)} · {duration(row.activeMs)} active · {workspace.time_zone}</p>
    {row.local&&<RecordingActions entry={row.local} onFresh={fresh} />}
    {row.server?.admission_kind==='stopped'&&<p className="small muted">Capture date reported by this device. Company quota accounted at {new Date(row.server.started_at).toLocaleString()}.</p>}
    {row.server&&current&&state.detail.status==='ready'&&(!state.detail.error)&&<ServerArtifacts key={accountId+':'+workspace.id+':'+workspace.role+':'+state.generation+':'+row.id+':'+(row.local?.record.finals.fast?.state==='received')+':'+(row.local?.record.finals.screenshots?.state==='received')} row={row} workspace={workspace} accountId={accountId} onExpired={onExpired}/>}
    {!row.local&&!row.server&&<p>This recording is unavailable.</p>}
    <Playback workspaceId={workspace.id} recordingId={row.id}/>
    <DeviceOptions/>
   </>:device.recordsStatus==='loading'?<LoadingFeedback>Opening local recordings…</LoadingFeedback>:!(workspace.kind==='business'&&(!current||state.detail.status==='loading'))&&<div className="content-state"><h1>Recording unavailable</h1><p>No accessible recording was found in this workspace. A folder-only recording may need its trusted recovery manifest.</p></div>}
  </section>:<div className="overview-grid"><div className="overview-primary">
   {children}
   <section className="history-section" aria-labelledby="history-heading"><div className="section-heading"><h2 id="history-heading">{recent?'Recent recordings':'Recording history'}</h2><div className="actions"><button type="button" className="text-button" onClick={()=>{void recorderService.reload();void store.refresh()}}>Refresh recordings</button>{recent&&<ViewLink route={{...route,view:'recordings',month,date:null,recording:null}} navigation={navigation}>View all</ViewLink>}</div></div>
    <p className="small muted">{workspace.kind==='personal'?'Encrypted recordings saved in this profile for this workspace.':recent?'Recent server results and recordings in this profile. Totals above are independent of these loaded rows.':'Visible server records for the selected date or month, plus this profile’s matching local recordings.'}</p>
    {!recent&&<div className="history-filters"><div className="field"><label htmlFor="recording-search">Search loaded recordings</label><input id="recording-search" name="recording-search" autoComplete="off" type="search" value={route.query} maxLength={200} placeholder="Date, mode or status" onChange={e=>navigation.navigate({...route,query:e.target.value},true)}/></div><p className="small muted">Search applies to loaded results only.{route.date?' Date: '+route.date: ' Month: '+month}</p></div>}
    {device.recordsStatus==='loading'&&<p role="status" className="small muted">Opening local recordings…</p>}
    {device.recordsStatus==='error'&&<p role="alert" className="field-error">Local recordings could not be read. Your encrypted files have not been deleted. Refresh to retry.</p>}
    {workspace.kind==='business'&&(!current||page?.status==='loading')&&<LoadingFeedback>Loading server recordings…</LoadingFeedback>}
    {page?.error&&<ErrorNotice error={page.error} onRetry={()=>void store.refresh()}/>}
    {display.length?<div className="table-scroll"><table className="recordings-table"><caption className="sr-only">{recent?'Recent recordings':'Recording history'} in {workspace.name}</caption><thead><tr><th scope="col">Recording</th><th scope="col">Mode</th><th scope="col">Active time</th><th scope="col">Status</th></tr></thead><tbody>{display.map(r=><tr key={r.accountId+':'+r.id}><td><ViewLink route={{...route,recording:r.id}} navigation={navigation}>{recordName(r,workspace.time_zone)}</ViewLink><span className="row-context">{workspace.name}{r.accountId!==accountId?' · Another recorder':''}</span></td><td>{modeName(r.mode)}</td><td>{duration(r.activeMs)}{r.local&&!r.server&&r.local.record.business&&<span className="row-context">Local time · pending admission or finalization</span>}</td><td>{status(r)}</td></tr>)}</tbody></table></div>:current&&page?.status!=='loading'&&device.recordsStatus!=='loading'&&<div className="empty-history"><p>{route.query?'No loaded recordings match your search.':route.date?'No recordings for this date.':'No recordings in this view yet.'}</p>{recent&&<p className="muted small">Start a session above. Personal recordings stay on this device.</p>}</div>}
    {!recent&&page?.nextCursor&&<button type="button" className="secondary" disabled={page.status==='loading'} onClick={()=>void store.loadMore()}>{page.status==='loading'?'Loading…':'Load more recordings'}</button>}
    {!recent&&<DeviceOptions/>}
   </section>
  </div><aside className="calendar-column"><Calendar month={month} selected={route.date} counts={counts} timeZone={calendar?.data?.time_zone??workspace.time_zone} loading={workspace.kind==='business'&&(!current||calendar?.status==='loading')||workspace.kind==='personal'&&device.recordsStatus==='loading'} error={calendar?.error??null} onRetry={()=>void store.refresh()} onMonth={m=>go({month:m,date:null,recording:null})} onDate={date=>go({view:'recordings',date,month:date?.slice(0,7)??navigation.getSnapshot().month??month,recording:null})}/><p className="calendar-scope small muted">{workspace.kind==='business'?'Counts follow your current server visibility in this workspace.':'Counts include completed local sessions with a nonempty final video. Both counts once.'}</p></aside></div>}
 </>
}
function status(row:RecordingRow):string{
 const r=row.local?.record
 if(r?.phase==='capturing')return 'Capturing'
 if(r?.phase==='paused')return 'Paused'
 if(r?.phase==='finalizing')return 'Finalizing'
 if(r?.phase==='interrupted')return 'Interrupted · recovery available'
 if(r?.business&&!r.admitted)return 'Saved locally · pending admission'
 const outputs=r?Object.values(r.finals):[]
 if(outputs.some(o=>o?.state==='attention')||r?.phase==='attention')return 'Needs attention'
 if(outputs.some(o=>o?.state==='uploading'))return 'Uploading'
 if(outputs.some(o=>o?.state==='waiting'))return 'Waiting for connection'
 if(row.server?.cloud_available)return row.server.media_protection==='encrypted_v1'?'Received · encrypted':'Available on server'
 if(r&&outputs.length)return 'Saved locally'
 return row.server?.status==='open'?'Capture open':row.server?.status==='abandoned'?'Abandoned':'No server media available'
}
type ArtifactState={kind:Kind;status:'loading'|'ready'|'missing'|'keyless'|'error'|'legacy';info?:EncryptionInfo;path?:string;error?:ReturnType<typeof asApiError>}
function ServerArtifacts({row,workspace,accountId,onExpired}:{row:RecordingRow;workspace:Workspace;accountId:string;onExpired:()=>void}){
 const [states,setStates]=useState<ArtifactState[]>(()=>kinds(row.server!.mode).map(kind=>({kind,status:'loading'}))),[playing,setPlaying]=useState<string|null>(null),[attempt,setAttempt]=useState(0)
 const server=row.server!
 useEffect(()=>{
  const controller=new AbortController();let live=true
  const outputs=kinds(server.mode)
  void Promise.all(outputs.map(async kind=>{
   let next:ArtifactState
   try{
    if(server.media_protection==='legacy_plaintext'){
     if(!server.cloud_playable)next={kind,status:'missing'}
     else next={kind,status:'legacy',path:await api.mediaHead(workspace.id,row.id,kind,controller.signal)}
    }else{
     const info=await api.encryption(workspace.id,row.id,kind,controller.signal)
     const device=await localRepository.deviceInfo(accountId)
     const usable=row.accountId===accountId&&device&&device.publicKey.x===info.public_key.x&&info.encryption.key_envelopes.some(e=>e.wrapping_key_id===device.wrappingId)
     next={kind,status:usable?'ready':'keyless',info}
    }
   }catch(error){if(isCancelled(error)||controller.signal.aborted)return;const e=asApiError(error);if(e.status===401)onExpired();next={kind,status:e.status===404?'missing':'error',error:e}}
   if(live&&!controller.signal.aborted)setStates(old=>old.map(s=>s.kind===kind?next:s))
  }))
  return()=>{live=false;controller.abort()}
 },[accountId,row.accountId,row.id,server.mode,server.media_protection,server.cloud_playable,workspace.id,onExpired,attempt])
 return <section className="server-artifacts"><h2>Server copies</h2><p className="small muted">{server.media_protection==='encrypted_v1'?'Encrypted availability confirms storage, signature and byte integrity. The server cannot decode or inspect this video.':'Legacy private video, validated separately by the server.'}</p>{states.map(s=><section className="recording-output" key={s.kind} aria-label={modeName(s.kind)+' server artifact'}><h3>{modeName(s.kind)}</h3>{s.status==='loading'?<p role="status">Checking server copy…</p>:s.status==='keyless'?<p>This profile does not hold the decryption key for this server copy. Signing in or workspace membership alone cannot restore it.</p>:s.status==='missing'?<div><p className="muted">No server artifact is currently available. This does not determine whether an upload is pending, failed or inaccessible.</p><button type="button" className="text-button" onClick={()=>{setStates(kinds(server.mode).map(kind=>({kind,status:'loading'})));setAttempt(a=>a+1)}}>Check server copy</button></div>:s.status==='error'&&s.error?<ErrorNotice error={s.error} onRetry={()=>{setStates(kinds(server.mode).map(kind=>({kind,status:'loading'})));setPlaying(null);setAttempt(a=>a+1)}}/>:<><p>{s.status==='legacy'?'Available · legacy plaintext':'Received by server · ciphertext signature verified'}</p><button type="button" className="secondary" onClick={()=>s.status==='legacy'?setPlaying(s.path!):void recorderService.playback({record:{accountId:row.accountId,workspaceId:workspace.id,workspaceName:workspace.name,id:row.id,finals:row.local?.record.finals}},s.kind,true)}>{s.status==='legacy'?'Play private server video':'Play encrypted server '+modeName(s.kind)}</button></>}</section>)}{playing&&<section className="local-playback" aria-label="Legacy server playback"><button type="button" className="secondary" onClick={()=>setPlaying(null)}>Close legacy playback</button><video controls playsInline src={playing} aria-label="Private legacy recording"/></section>}</section>
}
