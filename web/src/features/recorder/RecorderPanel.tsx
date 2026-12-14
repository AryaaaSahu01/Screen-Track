import {useEffect,useRef,useState,useSyncExternalStore} from 'react'
import type {ReactNode} from 'react'
import type {Workspace} from '../../lib/api'
import type {RecordingMode} from './core/samplePlan'
import {recorderService} from './service'
import {kinds} from './types'
import type {Kind} from './crypto'
const label=(kind:Kind)=>kind==='fast'?'Fast':'Screenshots'
const stateLabel={saved:'Saved locally',queued:'Queued for company upload',waiting:'Waiting for connection',uploading:'Uploading',received:'Received by server',attention:'Failure requiring attention'}
export function ActiveRecording(){
 const state=useSyncExternalStore(recorderService.subscribe,recorderService.getSnapshot)
 const r=state.active
 if(!r||!state.accountId)return null
 return <section className="recording-banner" aria-label="Current recording">
  <div><strong>{r.phase==='capturing'?'Capturing':r.phase==='finalizing'?'Finalizing':'Paused'} · {r.workspaceName}</strong><p>Destination: {r.destination}</p><p className="muted">{(r.activeMs/1000).toFixed(1)} active seconds · {r.accepted.fast} fast / {r.accepted.screenshots} screenshot samples committed · {r.missed.fast+r.missed.screenshots} missed</p></div>
  <div className="actions">{r.phase==='paused'&&<button type="button" className="secondary" onClick={()=>void recorderService.grantFolder()}>Grant folder access</button>}{r.phase==='finalizing'&&state.canCancel&&<button type="button" className="secondary" onClick={()=>recorderService.cancelProcessing()}>Cancel processing, keep saved samples</button>}<button type="button" className="secondary" disabled={r.phase==='finalizing'||r.phase==='paused'&&r.activeMs>=r.maxActiveMs} onClick={()=>void recorderService.pauseResume()}>{r.phase==='capturing'?'Pause':'Resume'}</button><button type="button" disabled={r.phase==='finalizing'} onClick={()=>void recorderService.stop()}>Stop</button></div>
  {r.business&&!r.admitted&&<p role="status">Pending company admission — local only. Stop and save locally, then choose Upload to request admission.</p>}
  {r.error&&<p role="status">{r.error}</p>}
 </section>
}
export function RecorderPanel({workspace,onStepUp,elevated,children}:{workspace:Workspace;onStepUp:()=>void;elevated:boolean;children?:ReactNode}){
 const state=useSyncExternalStore(recorderService.subscribe,recorderService.getSnapshot)
 const [mode,setMode]=useState<RecordingMode>('fast'),[quality,setQuality]=useState<'standard'|'high'>('standard')
 const errorRef=useRef<HTMLParagraphElement>(null)
 useEffect(()=>{if(state.error)errorRef.current?.focus()},[state.error])
 const destination=state.nextDestination??state.destination
 return <section className="recorder-panel" aria-labelledby="recorder-heading">
  <h2 id="recorder-heading">Start a session</h2>
  {!state.active?<form onSubmit={e=>{e.preventDefault();void recorderService.start(workspace,mode,quality)}}>
   <div className="recorder-fields">
    <div className="field"><label htmlFor="recording-mode">Mode</label><select id="recording-mode" name="mode" value={mode} onChange={e=>setMode(e.target.value as RecordingMode)}><option value="fast">Fast (1/sec)</option><option value="screenshots">Screenshots (30 sec)</option><option value="both">Both — two videos</option></select></div>
    <div className="field"><label htmlFor="recording-quality">Quality</label><select id="recording-quality" name="quality" value={quality} onChange={e=>setQuality(e.target.value as 'standard'|'high')}><option value="standard">Standard — up to 720p</option><option value="high">High — up to 1080p</option></select></div>
   </div>
   <div className="destination-row"><div><span className="muted">Destination{state.nextDestination?' · this recording only':' · default'}</span><p><strong>{destination.label}</strong></p></div><div className="actions"><button type="button" className="text-button" disabled={state.recordsStatus!=='ready'||state.choosing||state.busy} onClick={()=>void recorderService.folder(true)}>Change for this recording</button>{!state.folderReady&&<button type="button" className="secondary" disabled={state.choosing||state.recordsStatus!=='ready'} onClick={()=>void recorderService.folder()}>Choose save folder</button>}{destination.directory&&!state.folderReady&&<button type="button" className="secondary" onClick={()=>void recorderService.grantFolder()}>Grant folder access</button>}{state.nextDestination&&<button type="button" className="text-button" onClick={()=>recorderService.useDefaultDestination()}>Use default</button>}</div></div>
   {workspace.kind==='business'&&!state.enrolled&&<div className="recording-enrollment"><p>This device needs a confirmed signing identity before company capture and encrypted upload.</p><div className="actions">{!elevated&&<button type="button" className="secondary" onClick={onStepUp}>Confirm identity for uploads</button>}<button type="button" disabled={!elevated||state.busy||state.choosing} onClick={()=>void recorderService.enableUploads()}>{state.busy?'Enabling…':'Enable encrypted uploads'}</button></div></div>}
   {!state.folderReady&&<p role="status">Choose a writable save folder before recording. Desktop Chrome or Edge is required. Folder access can need renewal after reopening.</p>}
   <div className="actions"><button type="submit" disabled={!state.folderReady||state.recordsStatus!=='ready'||state.busy||state.choosing||workspace.kind==='business'&&!state.enrolled}>{state.recordsStatus==='loading'?'Opening local storage…':state.choosing?(state.preparing?'Preparing encrypted recording…':'Choose a source in the browser'):'Start recording'}</button><span className="muted small">One source. No audio. Saved encrypted on this device.</span></div>
  </form>:<p className="muted">Your session is recording to {state.active.destination}. Use the controls above; browsing another workspace does not move it.</p>}
  {state.error&&<p ref={errorRef} tabIndex={-1} role="alert" className="field-error">{state.error}</p>}
  <DeviceOptions />
  <details className="preview-disclosure"><summary>Screen preview</summary>{children}</details>
 </section>
}
export function DeviceOptions(){
 const state=useSyncExternalStore(recorderService.subscribe,recorderService.getSnapshot)
 return <details className="device-options"><summary>Device storage & recovery</summary>
  <p>Default destination: <strong>{state.destination.label}</strong></p>
  <div className="actions"><button type="button" className="secondary" disabled={state.recordsStatus!=='ready'||!!state.active||state.choosing||state.busy} onClick={()=>void recorderService.folder()}>Choose folder</button><button type="button" className="secondary" disabled={!state.destination.directory||state.busy} onClick={()=>void recorderService.grantFolder()}>Grant folder access</button></div>
  <p className="recorder-help">A one-recording change leaves this default intact. A selected folder contains encrypted files, not directly playable videos. Existing browser-private recordings stay in this profile; new recordings require a selected folder.</p>
  <p className="recorder-help">Keep this browser profile: it holds your nonextractable keys. Signing in cannot restore lost keys. Keys and personal recordings are never automatically uploaded.</p>
  <details><summary>Open recovery manifest</summary><label className="import-recovery">Trusted recovery manifest (.strecord)<input type="file" accept=".strecord" disabled={state.recordsStatus!=='ready'||state.busy||!!state.active} onChange={e=>{const file=e.target.files?.[0];if(file)void recorderService.importRecovery(file);e.target.value=''}} /></label><p className="recorder-help">Choose the original parent destination as the default first, then open its manifest in Screen-Track / account ID. Only this account and this profile's trusted keys can open it.</p></details>
  <details><summary>Timing, limits & licenses</summary><p className="recorder-help">Fast: 60 accepted samples make two seconds. Screenshots: each image holds for half a second. Pause excludes time. Up to 30 active minutes, 1 GiB local data and 128 MiB per final video. Missed samples are reported. Source aspect ratio is preserved.</p><a href="/licenses/README.txt" target="_blank" rel="noreferrer">Local encoder licenses and notices</a></details>
 </details>
}
export function RecordingActions({entry,onFresh}:{entry:import('../history/model').LocalEntry;onFresh:()=>void}){
 const state=useSyncExternalStore(recorderService.subscribe,recorderService.getSnapshot),r=entry.record
 return <div className="recording-actions">
  <p>Destination: {r.destination}</p>
  {r.phase==='interrupted'&&<p>Interrupted — capture did not continue while closed.</p>}
 {r.business&&!r.admitted&&<p role="status">Pending company admission. Kept locally; choose Upload after local finalization to request admission.</p>}
  {r.business&&r.admitted&&!r.serverFinalized&&<p role="status">Company finalization is pending. Retry when connected before uploading.</p>}
  {r.error&&<p className="field-error">{r.error}</p>}
  {!Object.keys(r.finals).length&&!state.active&&<div className="actions"><button type="button" className="secondary" disabled={state.busy} onClick={()=>void recorderService.start({id:r.workspaceId,name:r.workspaceName,kind:r.business?'business':'personal'},r.mode,r.quality,entry)}>Resume with new screen permission</button><button type="button" className="secondary" disabled={state.busy} onClick={()=>void recorderService.finishLocal(entry)}>Finish saved samples</button><button type="button" className="text-button" disabled={state.busy} onClick={onFresh}>Start fresh, keep this recording</button></div>}
  {r.phase==='attention'&&Object.keys(r.finals).length>0&&!state.active&&<button type="button" className="secondary" disabled={state.busy} onClick={()=>void recorderService.finishLocal(entry)}>Retry unfinished artifact</button>}
  {kinds(r.mode).map(kind=>{const output=r.finals[kind];return <section className="recording-output" key={kind} aria-label={label(kind)+' local artifact'}><h3>{label(kind)}</h3>{output?<><p>{stateLabel[output.state]} · {output.frames} samples · {output.duration.toFixed(3)} seconds · {(output.file.bytes/1048576).toFixed(2)} MiB</p>{output.error&&<p role="status">{output.error}</p>}<div className="actions"><button type="button" className="secondary" disabled={state.busy||state.playbackLoading} onClick={()=>void recorderService.playback(entry,kind)}>Play local {label(kind)}</button>{r.business&&<button type="button" className="secondary" disabled={state.recordsStatus!=='ready'||state.busy} onClick={()=>void recorderService.upload(entry,kind)}>{output.state==='received'?'Check server status':'Upload '+label(kind)}</button>}{output.state==='received'&&<button type="button" className="text-button" disabled={state.busy||state.playbackLoading} onClick={()=>void recorderService.playback(entry,kind,true)}>Play server copy</button>}</div></>:<p className="muted">{r.phase==='capturing'||r.phase==='paused'?'Capturing samples':r.phase==='finalizing'?'Finalizing':'No final video saved. Finish saved samples or retry the unfinished artifact.'}</p>}</section>})}
 </div>
}
export function Playback({workspaceId,recordingId}:{workspaceId:string;recordingId?:string}){
 const state=useSyncExternalStore(recorderService.subscribe,recorderService.getSnapshot)
 const visible=state.playback?.workspaceId===workspaceId&&(!recordingId||state.playback.recordingId===recordingId)
 return <>{state.playbackLoading&&<div className="actions"><p role="status">Preparing playback. Capture controls remain available.</p><button type="button" className="secondary" onClick={()=>recorderService.closePlayback()}>Cancel playback</button></div>}{visible&&state.playback&&<section className="local-playback" aria-label="Decrypted recording playback"><div className="preview-heading"><h3>{state.playback.label}</h3><button type="button" className="secondary" onClick={()=>recorderService.closePlayback()}>Close playback</button></div><video controls playsInline src={state.playback.url} aria-label="Locally decrypted timelapse" /><p className="recorder-help">Decrypted in this browser after signature and integrity checks. No audio.</p></section>}</>
}
