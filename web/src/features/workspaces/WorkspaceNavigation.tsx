import type {WorkspaceState,WorkspaceStore} from './workspaces'
import {ErrorNotice,LoadingFeedback} from '../../components/Feedback'
import type {NavigationStore,Route} from '../../app/navigation'
import type {ThemePreference,ThemeStore} from '../../app/theme'
import {ViewLink} from '../history/RecordingHistory'
export function WorkspaceNavigation({state,store,onStepUp,stepUpPending,route,navigation,theme,preference}:{state:WorkspaceState;store:WorkspaceStore;onStepUp:()=>void;stepUpPending:boolean;route:Route;navigation:NavigationStore;theme:ThemeStore;preference:ThemePreference}){
 const selected=state.selection.status==='ready'?state.selection.workspace.id:state.selection.status==='none'?'':state.selection.id
 const role=state.selection.status==='ready'?state.selection.workspace.role:null
 return <aside className="workspace-sidebar" aria-label="Workspace and navigation">
  <div className="workspace-switcher field"><label htmlFor="workspace-select">Workspace</label><select id="workspace-select" name="workspace" value={state.creation.view?'create':selected} disabled={state.creation.status==='pending'||state.list.status==='loading'} onChange={e=>{
   const value=e.target.value
   if(value==='create'){store.beginCreate()}
   else if(value==='join'){store.closeCreate();navigation.navigate({...route,view:'join',recording:null,invalid:null})}
   else{store.closeCreate();navigation.navigate({...route,workspace:value,recording:null,date:null,month:null,query:'',invalid:null});void store.select(value)}
  }}><option value="" disabled>Choose workspace</option>{state.list.items.map(w=><option key={w.id} value={w.id}>{w.name} · {w.kind==='personal'?'Personal':'Business'}</option>)}<option value="create">Create business workspace…</option><option value="join">Join workspace…</option></select>{role&&<p className="role-name small muted">Role: {role}</p>}</div>
  {state.list.status==='loading'&&<LoadingFeedback>Loading workspaces…</LoadingFeedback>}
  {state.list.status==='error'&&state.list.error&&<ErrorNotice error={state.list.error} onRetry={()=>void store.reload()} onStepUp={onStepUp} pending={stepUpPending}/>}
  <nav className="primary-navigation" aria-label="Main navigation" onClick={()=>{store.closeCreate()}}>{(['overview','recordings','people','settings'] as const).map(view=><ViewLink key={view} route={{...route,view,recording:null,query:'',invalid:null}} navigation={navigation} className={!state.creation.view&&route.view===view?'nav-link current':'nav-link'}>{view.charAt(0).toUpperCase()+view.slice(1)}</ViewLink>)}</nav>
  <div className="sidebar-bottom"><div className="field"><label htmlFor="theme-select">Theme</label><select id="theme-select" name="theme" value={preference} onChange={e=>theme.set(e.target.value as ThemePreference)}><option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option></select></div><button type="button" className="text-button" disabled={state.list.status==='loading'||state.creation.status==='pending'} onClick={()=>void store.reload()}>Refresh workspaces</button><p className="small muted">Access and roles are managed by the workspace.</p></div>
 </aside>
}
