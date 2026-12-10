import {useEffect,useRef,useState,useSyncExternalStore} from 'react'
import type {ReactNode} from 'react'
import type {Workspace} from '../../lib/api'
import type {RecordingMode} from './core/samplePlan'
import {recorderService} from './service'
import {kinds} from './types'
import type {Kind} from './crypto'
const label=(kind:Kind)=>kind==='fast'?'Fast':'Screenshots'
const stateLabel={saved:'Saved locally',waiting:'Waiting for connection',uploading:'Uploading',received:'Received by server',attention:'Failure requiring attention'}
export function ActiveRecording(){
 const state=useSyncExternalStore(recorderService.subscribe,recorderService.getSnapshot)
 const r=state.active
 if(!r||!state.accountId)return null
 return <section className="recording-banner" aria-label="Current recording">
  <div><strong>{r.phase==='capturing'?'Capturing':r.phase==='finalizing'?'Finalizing':'Paused'} · {r.workspaceName}</strong><p>Destination: {r.destination}</p><p className="muted">{(r.activeMs/1000).toFixed(1)} active seconds · {r.accepted.fast} fast / {r.accepted.screenshots} screenshot samples committed · {r.missed.fast+r.missed.screenshots} missed</p></div>
  <div className="actions">{r.phase==='finalizing'&&state.canCancel&&<button type="button" className="secondary" onClick={()=>recorderService.cancelProcessing()}>Cancel processing, keep saved samples</button>}<button type="button" className="secondary" disabled={r.phase==='finalizing'||r.phase==='paused'&&r.activeMs>=r.maxActiveMs} onClick={()=>void recorderService.pauseResume()}>{r.phase==='capturing'?'Pause':'Resume'}</button><button type="button" disabled={r.phase==='finalizing'} onClick={()=>void recorderService.stop()}>Stop</button></div>
  {r.business&&!r.admitted&&<p role="status">Pending company admission — local only. Offline admission is not implemented.</p>}
  {r.error&&<p role="status">{r.error}</p>}
 </section>
}
export function RecorderPanel({workspace,onStepUp,elevated,children}:{workspace:Workspace;onStepUp:()=>void;elevated:boolean;children?:ReactNode}){
 const state=useSyncExternalStore(recorderService.subscribe,recorderService.getSnapshot)
 const [mode,setMode]=useState<RecordingMode>('fast'),[quality,setQuality]=useState<'standard'|'high'>('standard')
 const errorRef=useRef<HTMLParagraphElement>(null)
 useEffect(()=>{if(state.error)errorRef.current?.focus()},[state.error])
 return <section className="recorder-panel" aria-labelledby="recorder-heading">
  <h2 id="recorder-heading">Record a timelapse</h2>
  <p className="muted">Samples are encrypted on this device. Encoding runs locally with FFmpeg.</p>
  {!state.active&&<form onSubmit={e=>{e.preventDefault();void recorderService.start(workspace,mode,quality)}}>
   <div className="recorder-fields">
    <div className="field"><label htmlFor="recording-workspace">Recording workspace</label><input id="recording-workspace" name="workspace" value={workspace.name} readOnly /></div>
    <div className="field"><label htmlFor="recording-mode">Mode</label><select id="recording-mode" name="mode" value={mode} onChange={e=>setMode(e.target.value as RecordingMode)}><option value="fast">Fast (1/sec)</option><option value="screenshots">Screenshots (30 sec)</option><option value="both">Both — two independent videos</option></select></div>
    <div className="field"><label htmlFor="recording-quality">Quality</label><select id="recording-quality" name="quality" value={quality} onChange={e=>setQuality(e.target.value as 'standard'|'high')}><option value="standard">Standard — up to 720p</option><option value="high">High — up to 1080p</option></select></div>
   </div>
   <p>Destination: <strong>{state.destination.label}</strong></p>
   <div className="actions"><button type="button" className="secondary" disabled={state.choosing||state.busy} onClick={()=>void recorderService.folder()}>Choose folder</button><button type="button" className="text-button" disabled={state.choosing||state.busy} onClick={()=>void recorderService.browserStorage()}>Use browser-private storage</button></div>
   {workspace.kind==='business'&&!state.enrolled&&<div className="recording-enrollment"><p>Company uploads require this device’s signing key to be enrolled with fresh identity confirmation.</p><div className="actions">{!elevated&&<button type="button" className="secondary" onClick={onStepUp}>Confirm identity for uploads</button>}<button type="button" disabled={!elevated||state.busy||state.choosing} onClick={()=>void recorderService.enableUploads()}>{state.busy?'Enabling…':'Enable encrypted uploads'}</button></div></div>}
   <button type="submit" disabled={state.busy||state.choosing||workspace.kind==='business'&&!state.enrolled}>{state.choosing?(state.preparing?'Preparing encrypted recording…':'Choose a source in the browser'):'Start recording'}</button>
  </form>}
  <p className="recorder-help">Fast: 60 accepted samples make two seconds. Screenshots: each image holds for half a second. Pause excludes time. Limit: 30 active minutes, 128 MiB per final video. No audio is captured.</p>
  <p className="recorder-help">Keep this browser profile: it holds your nonextractable recovery keys. Signing in cannot restore lost keys. Browser-private files stay in this profile; a selected folder contains encrypted files, not directly playable videos.</p>
  <p className="recorder-help"><a href="/licenses/README.txt" target="_blank" rel="noreferrer">Local encoder licenses and notices</a></p>
  {state.error&&<p ref={errorRef} tabIndex={-1} role="alert" className="field-error">{state.error}</p>}
  {children}
  <div className="local-recordings"><div className="preview-heading"><h2>On this device</h2><button type="button" className="text-button" disabled={state.busy} onClick={()=>void recorderService.reload()}>Refresh local recordings</button></div>
   <label className="import-recovery">Open a trusted recovery manifest (.strecord)<input type="file" accept=".strecord" disabled={state.busy||!!state.active} onChange={e=>{const file=e.target.files?.[0];if(file)void recorderService.importRecovery(file);e.target.value=''}} /></label>
   <p className="recorder-help">For folder recovery, choose the original parent destination above, then open its manifest in Screen-Track / account ID. Only this account and browser’s trusted keys can open it.</p>
   {!state.records.length?<p className="muted">No recordings saved in this browser for this account.</p>:<ul className="recording-list">{state.records.map(entry=>{
    const r=entry.record
    return <li key={r.id}><h3>{r.workspaceName} · {r.mode}</h3><p>{new Date(r.createdAt).toLocaleString()} · {r.phase==='interrupted'?'Interrupted — capture did not continue while closed':r.phase==='saved'?'Saved locally':r.phase}</p><p>Destination: {r.destination}</p>
     {r.business&&!r.admitted&&<p role="status">Pending company admission. Kept locally; offline admission is not implemented.</p>}
     {r.business&&r.admitted&&!r.serverFinalized&&<p role="status">Company finalization is pending. Retry when connected before uploading.</p>}
     {r.error&&<p className="field-error">{r.error}</p>}
     {!Object.keys(r.finals).length&&!state.active&&<div className="actions">
      {<button type="button" className="secondary" disabled={state.busy} onClick={()=>void recorderService.start({id:r.workspaceId,name:r.workspaceName,kind:r.business?'business':'personal'},r.mode,r.quality,entry)}>Resume with new screen permission</button>}
      <button type="button" className="secondary" disabled={state.busy} onClick={()=>void recorderService.finishLocal(entry)}>Finish saved samples</button>
      <button type="button" className="text-button" disabled={state.busy} onClick={()=>document.getElementById('recording-mode')?.focus()}>Start fresh, keep this recording</button>
     </div>}
     {r.phase==='attention'&&Object.keys(r.finals).length>0&&!state.active&&<button type="button" className="secondary" disabled={state.busy} onClick={()=>void recorderService.finishLocal(entry)}>Retry unfinished artifact</button>}
     {kinds(r.mode).map(kind=>{const output=r.finals[kind];return output?<div className="recording-output" key={kind}><p><strong>{label(kind)}</strong> · {stateLabel[output.state]} · {output.frames} samples · {output.duration.toFixed(3)} seconds · {(output.file.bytes/1048576).toFixed(2)} MiB</p>{output.error&&<p role="status">{output.error}</p>}<div className="actions"><button type="button" className="secondary" disabled={state.busy||state.playbackLoading} onClick={()=>void recorderService.playback(entry,kind)}>Play local {label(kind)}</button>{r.business&&r.admitted&&<button type="button" className="secondary" disabled={state.busy||!!state.active} onClick={()=>void recorderService.upload(entry,kind)}>{output.state==='received'?'Check server status':'Upload '+label(kind)}</button>}{output.state==='received'&&<button type="button" className="text-button" disabled={state.busy||state.playbackLoading} onClick={()=>void recorderService.playback(entry,kind,true)}>Play server copy</button>}</div></div>:null})}
    </li>
   })}</ul>}
  </div>
  {state.playbackLoading&&<div className="actions"><p role="status">Preparing playback. Capture controls remain available.</p><button type="button" className="secondary" onClick={()=>recorderService.closePlayback()}>Cancel playback</button></div>}
  {state.playback&&<section className="local-playback" aria-label="Decrypted recording playback"><div className="preview-heading"><h3>{state.playback.label}</h3><button type="button" className="secondary" onClick={()=>recorderService.closePlayback()}>Close playback</button></div><video controls playsInline src={state.playback.url} aria-label="Locally decrypted timelapse" /><p className="recorder-help">Decrypted in this browser after signature and integrity checks. No audio.</p></section>}
 </section>
}
