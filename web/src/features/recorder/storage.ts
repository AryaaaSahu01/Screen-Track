import { newIdentity, sealArtifact, openArtifact, pack, unpack, utf8 } from './crypto.ts'
import type { Bytes, Identity, Kind, Sealed } from './crypto.ts'
import type { Destination, LocalRecording, ObjectRef } from './types.ts'
import { LIMITS } from './types.ts'
import type {DeliveryState} from './delivery.ts'
type Row={key:string;account:string;id:string;workspace:string;destination:Destination;blob:Blob}
type Directory=FileSystemDirectoryHandle & {queryPermission:(o:{mode:'readwrite'})=>Promise<PermissionState>;requestPermission:(o:{mode:'readwrite'})=>Promise<PermissionState>}
let opening:Promise<IDBDatabase>|undefined
function database(){
 return opening??=new Promise<IDBDatabase>((resolve,reject)=>{
  const request=indexedDB.open('screen-track-recorder-v1',2)
  let blocked=false
  request.onblocked=()=>{blocked=true;opening=undefined;reject(Error('Close other Screen-Track tabs, then reload to upgrade local recovery storage. Your files are retained.'))}
  request.onupgradeneeded=()=>{for(const name of ['keys','records','files','settings','delivery'])if(!request.result.objectStoreNames.contains(name))request.result.createObjectStore(name);const store=request.transaction!.objectStore('delivery');if(!store.indexNames.contains('pending'))store.createIndex('pending',['account','active'])}
  request.onsuccess=()=>{if(blocked){request.result.close();return}request.result.onversionchange=()=>{request.result.close();opening=undefined};resolve(request.result)};request.onerror=()=>{opening=undefined;reject(Error('Local recovery storage could not be opened.'))}
 })
}
async function transaction<T>(store:string,mode:IDBTransactionMode,operation:(s:IDBObjectStore)=>IDBRequest<T>):Promise<T>{
 const db=await database()
 return new Promise((resolve,reject)=>{
  const tx=db.transaction(store,mode,{durability:'strict'}),request=operation(tx.objectStore(store));let value:T
  request.onsuccess=()=>{value=request.result}
  tx.oncomplete=()=>resolve(value)
  tx.onabort=()=>reject(tx.error??Error('The encrypted local save was not committed.'))
  tx.onerror=()=>{} // onabort retains the real quota/permission exception.
 })
}
const get=<T>(s:string,k:string)=>transaction<T|undefined>(s,'readonly',o=>o.get(k))
const put=(s:string,k:string,v:unknown)=>transaction(s,'readwrite',o=>o.put(v,k))
const safeId=(s:string)=>{if(!/^[a-f0-9-]{36}$/.test(s))throw Error('Invalid local object identifier.');return s}
export class LocalRepository{
 async deliveries(account:string):Promise<DeliveryState[]>{
  return transaction<DeliveryState[]>('delivery','readonly',o=>o.index('pending').getAll(IDBKeyRange.only([account,1]),128))
 }
 async updateDelivery(account:string,id:string,change:(state:DeliveryState)=>DeliveryState):Promise<DeliveryState>{
  const db=await database(),key=account+':'+id
  return new Promise((resolve,reject)=>{
   const tx=db.transaction('delivery','readwrite',{durability:'strict'}),store=tx.objectStore('delivery'),request=store.get(key);let value:DeliveryState
   request.onsuccess=()=>{try{
    value=change(request.result??{account,id,outputs:{}});if(value.account!==account||value.id!==id)throw Error('Wrong delivery scope.')
    value.active=value.finishRequested&&!value.serverFinalized||Object.values(value.outputs).some(work=>work?.queued&&work.progress.state!=='received')?1:0
    if(value.active===1&&request.result?.active!==1){const count=store.index('pending').count(IDBKeyRange.only([account,1]));count.onsuccess=()=>{if(count.result>=128){tx.abort();reject(Error('The company upload queue has reached its 128-recording limit. Existing local files are retained.'))}else store.put(value,key)}}else store.put(value,key)
   }catch(error){tx.abort();reject(error)}}
   tx.oncomplete=()=>resolve(value);tx.onabort=()=>reject(tx.error??Error('The upload intent was not durably queued.'));tx.onerror=()=>{}
  })
 }
 private async withDelivery(record:LocalRecording):Promise<LocalRecording>{
  const state=await get<DeliveryState>('delivery',record.accountId+':'+record.id)
  if(state){
   if(state.admitted)record.admitted=true
   if(state.serverFinalized)record.serverFinalized=true
   if(state.admittedAt)record.admittedAt=state.admittedAt
   if(state.error)record.error=state.error
   for(const kind of ['fast','screenshots'] as const){const work=state.outputs[kind],output=record.finals[kind];if(work&&output&&output.file.id===work.fileId)record.finals[kind]={...output,...work.progress,file:output.file}}
  }
  return record
 }
 async entry(account:string,id:string):Promise<{record:LocalRecording;destination:Destination}|undefined>{
  const row=await get<Row>('records',account+':'+id);if(!row||row.account!==account)return
  return {record:await this.withDelivery(await this.decode(row.blob,account)),destination:row.destination}
 }
 private identities=new Map<string,Promise<Identity>>()
 private writes=new Map<string,Promise<void>>()
 async identity(account:string):Promise<Identity>{
  safeId(account)
  let pending=this.identities.get(account)
  if(!pending){
   pending=(async()=>{const old=await get<Identity>('keys',account);if(old)return old
    const fresh=await newIdentity()
    try{await transaction('keys','readwrite',o=>o.add(fresh,account));return fresh}catch(error){const concurrent=await get<Identity>('keys',account);if(concurrent)return concurrent;throw error}
   })()
   this.identities.set(account,pending)
   pending.catch(()=>this.identities.delete(account))
  }
  return pending
 }
 async deviceInfo(account:string):Promise<{publicKey:JsonWebKey;wrappingId:string}|null>{
  const keys=await get<Identity>('keys',safeId(account));return keys?{publicKey:keys.publicKey,wrappingId:keys.id}:null
 }
 async enrollmentRequest(account:string,id:string,renew=false):Promise<string>{
  const key='enrollment:'+account+':'+id,old=await get<string>('settings',key);if(old&&!renew)return old
  const request=crypto.randomUUID();await put('settings',key,request);return request
 }
 async defaultDestination(account:string):Promise<Destination>{return (await get<Destination>('settings',account))??{label:'Choose a save folder',directory:null}}
 async setDefault(account:string,destination:Destination){await put('settings',account,destination)}
 async permission(destination:Destination,request=false){
  if(!destination.directory)return
  const dir=destination.directory as Directory
  const status=await (request?dir.requestPermission({mode:'readwrite'}):dir.queryPermission({mode:'readwrite'}))
  if(status!=='granted')throw Error('Folder permission is required. Grant access to the original destination; your encrypted data is retained.')
 }
 async space(additional:number,record?:LocalRecording){
  const estimate=await navigator.storage.estimate()
  if(estimate.quota!==undefined&&estimate.usage!==undefined&&estimate.quota-estimate.usage<additional+LIMITS.minFree)throw Error('Local storage is nearly full. Capture is paused; committed encrypted segments are preserved.')
  if(record&&record.bytes+additional>LIMITS.recordBytes)throw Error('This recording reached the 1 GiB local limit. Stop to preserve and finish it.')
 }
 private key(r:Pick<LocalRecording,'accountId'|'id'>,id:string){return r.accountId+':'+r.id+':'+safeId(id)}
 private async directory(r:Pick<LocalRecording,'accountId'|'id'>,destination:Destination){
  await this.permission(destination)
  const root=await destination.directory!.getDirectoryHandle('Screen-Track',{create:true})
  const account=await root.getDirectoryHandle(safeId(r.accountId),{create:true})
  return {account,objects:await account.getDirectoryHandle(safeId(r.id),{create:true})}
 }
 private async writeFile(directory:FileSystemDirectoryHandle,name:string,blob:Blob){
  const handle=await directory.getFileHandle(name,{create:true}),writer=await handle.createWritable()
  try{await writer.write(blob);await writer.close()}catch(error){await writer.abort().catch(()=>{});throw error}
 }
 async write(r:LocalRecording,destination:Destination,artifact:Kind,bytes:Bytes,purpose:ObjectRef['purpose'],metadata:Record<string,unknown>={}):Promise<ObjectRef>{
  if(r.requiresFolder&&!destination.directory)throw Error('Choose the original save folder; browser-private fallback is not permitted.')
  await this.space(bytes.length+32768,r)
  const sealed=await sealArtifact(bytes,{purpose,...metadata},{account_id:r.accountId,workspace_id:r.workspaceId,recording_id:r.id,artifact},await this.identity(r.accountId)),blob=pack(sealed),id=sealed.descriptor.artifact_id
  if(destination.directory)await this.writeFile((await this.directory(r,destination)).objects,id+'.ste',blob)
  else await put('files',this.key(r,id),blob)
  return {id,artifact,bytes:blob.size,purpose}
 }
 async sealed(r:Pick<LocalRecording,'accountId'|'workspaceId'|'id'>,destination:Destination,ref:ObjectRef):Promise<Sealed>{
  let blob:Blob|undefined
  if(destination.directory)blob=await (await (await this.directory(r,destination)).objects.getFileHandle(safeId(ref.id)+'.ste')).getFile()
  else blob=await get<Blob>('files',this.key(r,ref.id))
  if(!blob)throw Error('An encrypted local segment is unavailable. Restore its original folder or browser data.')
  if(ref.purpose==='sample'&&blob.size>LIMITS.sampleBytes+40000)throw Error('A saved sample exceeds its encrypted size limit.')
  return unpack(blob)
 }
 async read(r:Pick<LocalRecording,'accountId'|'workspaceId'|'id'>,destination:Destination,ref:ObjectRef):Promise<Bytes>{
  const file=await this.sealed(r,destination,ref),result=await openArtifact(file.descriptor,file.bytes,await this.identity(r.accountId),{account_id:r.accountId,workspace_id:r.workspaceId,recording_id:r.id,artifact:ref.artifact,artifact_id:ref.id})
  const meta=JSON.parse(new TextDecoder().decode(result.metadata));result.metadata.fill(0)
  if(meta.purpose!==ref.purpose){result.bytes.fill(0);throw Error('Encrypted object purpose does not match its recording.')}
  return result.bytes
 }
 save(record:LocalRecording,destination:Destination):Promise<void>{
  if(record.requiresFolder&&!destination.directory)return Promise.reject(Error('Choose the original save folder before saving this recording.'))
  const snapshot=structuredClone(record),key=record.accountId+':'+record.id
  const pending=(this.writes.get(key)??Promise.resolve()).catch(()=>{}).then(async()=>{
   const sealed=await sealArtifact(utf8(JSON.stringify(snapshot)),{purpose:'journal'},{account_id:snapshot.accountId,workspace_id:snapshot.workspaceId,recording_id:snapshot.id,artifact:'fast'},await this.identity(snapshot.accountId)),blob=pack(sealed)
   if(destination.directory)await this.writeFile((await this.directory(snapshot,destination)).account,snapshot.id+'.strecord',blob)
   await put('records',key,{key,account:snapshot.accountId,id:snapshot.id,workspace:snapshot.workspaceId,destination,blob} satisfies Row)
  })
  this.writes.set(key,pending);return pending
 }
 private async decode(blob:Blob,account:string):Promise<LocalRecording>{
  if(blob.size>2*1024*1024+40000)throw Error('Recovery manifest exceeds the 2 MiB limit.')
  const file=await unpack(blob),d=file.descriptor
  if(d.account_id!==account)throw Error('This recovery package belongs to another account.')
  if(file.bytes.length>2*1024*1024)throw Error('Recovery manifest exceeds the 2 MiB limit.')
  const opened=await openArtifact(d,file.bytes,await this.identity(account),d)
  const meta=JSON.parse(new TextDecoder().decode(opened.metadata))
  if(meta.purpose!=='journal')throw Error('Select a recording recovery manifest (.strecord).')
  let r:LocalRecording
  try{r=JSON.parse(new TextDecoder().decode(opened.bytes))}finally{opened.bytes.fill(0);opened.metadata.fill(0)}
  if(r.accountId!==account||r.workspaceId!==d.workspace_id||r.id!==d.recording_id||!['fast','screenshots','both'].includes(r.mode)||!['standard','high'].includes(r.quality)||!Number.isFinite(r.activeMs)||r.activeMs<0||r.activeMs>LIMITS.maxActiveMs)throw Error('Invalid authenticated recovery manifest.')
  for(const kind of ['fast','screenshots'] as const)for(const ref of [...r.pending[kind],...r.parts[kind],...(r.finals[kind]?[r.finals[kind]!.file]:[])]){
   safeId(ref.id);if(ref.artifact!==kind||!['sample','part','final'].includes(ref.purpose))throw Error('Invalid recovery object reference.')
  }
  if(r.phase==='capturing'||r.phase==='paused'||r.phase==='finalizing')r.phase='interrupted'
  for(const output of Object.values(r.finals))if(output?.state==='uploading'){output.state='waiting';output.error='Upload was interrupted. Retry to read authoritative server progress; the encrypted local file is retained.'}
  return r
 }
 async list(account:string):Promise<{record:LocalRecording;destination:Destination}[]>{
  const rows=await transaction<Row[]>('records','readonly',o=>o.getAll()),result=[]
  for(const row of rows.filter(row=>row.account===account)){const record=await this.withDelivery(await this.decode(row.blob,account));result.push({record,destination:row.destination})}
  return result.sort((a,b)=>b.record.createdAt.localeCompare(a.record.createdAt))
 }
 async importPackage(blob:Blob,account:string,destination:Destination){
  const r=await this.decode(blob,account);await this.permission(destination,true)
  for(const kind of ['fast','screenshots'] as const)for(const ref of [...r.pending[kind],...r.parts[kind],...(r.finals[kind]?[r.finals[kind]!.file]:[])]){
   const bytes=await this.read(r,destination,ref);bytes.fill(0)
  }
  r.destination=destination.label;await this.save(r,destination);return r
 }
}
export const localRepository=new LocalRepository()
export async function chooseFolder():Promise<Destination>{
 const picker=(window as Window&{showDirectoryPicker?: (o:{id:string;mode:'readwrite'})=>Promise<FileSystemDirectoryHandle>}).showDirectoryPicker
 if(!picker)throw Error('Recording requires desktop Chrome or Edge with folder access. This browser cannot choose a save folder.')
 const directory=await picker({id:'screen-track-recordings',mode:'readwrite'})
 return {label:directory.name+' / Screen-Track',directory}
}
