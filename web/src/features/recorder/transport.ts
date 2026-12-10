import {ApiError} from '../../lib/api.ts'
import {b64,unb64,utf8,concat,u64,unhex,digest,signerId} from './crypto.ts'
import type {Bytes,Descriptor,Identity,Kind,Sealed} from './crypto.ts'
import type {LocalRecording} from './types.ts'
async function readBounded(response:Response,limit:number,signal?:AbortSignal):Promise<Bytes>{
 if(Number(response.headers.get('Content-Length'))>limit||!response.body)throw new ApiError('invalid_response','The service response is unavailable or exceeds its size limit.')
 const reader=response.body.getReader(),parts:Bytes[]=[];let total=0
 let interrupted:(reason:unknown)=>void=()=>{}
 const cancelled=new Promise<never>((_resolve,reject)=>{interrupted=reject})
 const abort=()=>{interrupted(signal?.reason??new DOMException('Cancelled','AbortError'));void reader.cancel().catch(()=>{})}
 signal?.addEventListener('abort',abort,{once:true})
 if(signal?.aborted)abort()
 try{
  for(;;){const chunk=await Promise.race([reader.read(),cancelled]);if(chunk.done)break;total+=chunk.value.length;if(total>limit)throw new ApiError('invalid_response','The service response exceeds its size limit.');parts.push(new Uint8Array(chunk.value))}
  const result=new Uint8Array(total);let offset=0;for(const p of parts){result.set(p,offset);offset+=p.length}return result
 }finally{signal?.removeEventListener('abort',abort);void reader.cancel().catch(()=>{});reader.releaseLock();for(const p of parts)p.fill(0)}
}
async function readSmallJSON(response:Response):Promise<unknown>{
 try{return JSON.parse(new TextDecoder().decode(await readBounded(response,65536)))}
 catch(error){if(error instanceof ApiError)throw error;throw new ApiError('invalid_response','The service returned an unexpected JSON response. Retry using the saved request.')}
}

export const responseTiming=Symbol('HTTP response clock')
export function leaseRemaining(capture:{lease_until:string;[responseTiming]?:{serverMS:number;transitMS:number}}):number{
 const timing=capture[responseTiming],expires=Date.parse(capture.lease_until)
 if(!timing||!Number.isFinite(timing.serverMS)||!Number.isFinite(timing.transitMS)||timing.transitMS<0||!Number.isFinite(expires))throw Error('The service did not supply an authoritative lease clock. Retry when connected.')
 // HTTP Date has one-second precision. Subtract two seconds plus the complete transit.
 return Math.max(0,expires-timing.serverMS-timing.transitMS-2000)
}

export type Capture={capture_id:string;lease_until:string;reserved_until:string;max_active_ms:number;recording:{id:string;account_id:string;workspace_id:string};[responseTiming]?:{serverMS:number;transitMS:number}}
export type Progress={received_bytes:number;total_bytes:number;chunk_bytes:number;state:string;generation:number;representation:string;verification:string}
export type MediaTransport={request:<T>(path:string,method?:string,body?:unknown,headers?:Record<string,string>)=>Promise<T>}
export function mediaTransport(signal?:AbortSignal,onExpired?:()=>void):MediaTransport{
 return {async request<T>(path:string,method='GET',body?:unknown,headers={}):Promise<T>{
  const started=performance.now(),controller=new AbortController(),abort=()=>controller.abort()
  if(signal?.aborted)throw new DOMException('Cancelled','AbortError')
  signal?.addEventListener('abort',abort,{once:true})
  const timer=setTimeout(abort,body instanceof Uint8Array?90000:15000)
  try{
   const response=await fetch(path,{method,signal:controller.signal,credentials:'same-origin',cache:'no-store',redirect:'error',headers:{Accept:'application/json',...(body instanceof Uint8Array?{'Content-Type':'application/octet-stream'}:body?{'Content-Type':'application/json'}:{}),...headers},body:body instanceof Uint8Array?body as Bytes:body?JSON.stringify(body):undefined})
   if(signal?.aborted)throw new DOMException('Cancelled','AbortError')
   if(response.status===401)onExpired?.()
   if(!response.ok){
    const candidate=await readSmallJSON(response).catch(()=>({}))
    const payload=candidate&&typeof candidate==='object'?candidate as Record<string,unknown>:{},raw=response.headers.get('Retry-After'),time=raw?(/^\d+$/.test(raw)?Date.now()+Number(raw)*1000:Date.parse(raw)):null
    throw new ApiError(response.status===401?'unauthenticated':response.status===403?'denied':response.status===409?'conflict':response.status===429?'rate_limited':response.status>=500?'service':'invalid',response.status<500&&typeof payload.message==='string'?payload.message.slice(0,500):'The recording service is unavailable. Your local file is retained.',{status:response.status,code:typeof payload.code==='string'?payload.code:'media_request_failed',retryAt:time&&Number.isFinite(time)?time:null})
   }
   if(response.status===204)return undefined as T
   const payload=await readSmallJSON(response)
   if(payload&&typeof payload==='object')Object.defineProperty(payload,responseTiming,{value:{serverMS:Date.parse(response.headers.get('Date')??''),transitMS:performance.now()-started}})
   return payload as T
  }catch(error){if(signal?.aborted)throw new DOMException('Cancelled','AbortError');if(error instanceof ApiError)throw error;throw new ApiError('network','Connection interrupted. Keep your local recording and retry.')}
  finally{clearTimeout(timer);signal?.removeEventListener('abort',abort)}
 }}
}
const sleep=(ms:number,signal?:AbortSignal)=>new Promise<void>((resolve,reject)=>{
 if(signal?.aborted){reject(new DOMException('Cancelled','AbortError'));return}
 const abort=()=>{clearTimeout(timer);reject(new DOMException('Cancelled','AbortError'))}
 const timer=setTimeout(()=>{signal?.removeEventListener('abort',abort);resolve()},ms);signal?.addEventListener('abort',abort,{once:true})
})
export const basePath=(r:Pick<LocalRecording,'workspaceId'|'id'>)=>'/api/v1/workspaces/'+r.workspaceId+'/recordings/'+r.id
export async function enrollIdentity(account:string,keys:Identity,api:MediaTransport,requestId:string,renewRequest?:()=>Promise<string>):Promise<void>{
 try{
  const id=await signerId(keys),list=await api.request<{items:{key_id:string;revoked_at:string|null}[]}>('/api/v1/me/signing-keys')
  if(!Array.isArray(list.items)||list.items.length>64)throw Error('The service returned an invalid device-key list.')
  const trusted=list.items.find(k=>k.key_id===id)
  if(trusted){if(trusted.revoked_at)throw Error('This device signing key was revoked. It cannot be silently replaced.');return}
  const public_key={kty:'OKP',crv:'Ed25519',x:keys.publicKey.x}
  const c=await api.request<{id:string;account_id:string;key_id:string;public_key:JsonWebKey;nonce:string;expires_at:string;proof_bytes:string;[responseTiming]?:{serverMS:number;transitMS:number}}>('/api/v1/me/signing-key-challenges','POST',{request_id:requestId,public_key})
  const now=c[responseTiming]?.serverMS??Date.now(),expires=Date.parse(c.expires_at)
  if(c.account_id!==account||c.key_id!==id||c.public_key.x!==keys.publicKey.x||!Number.isFinite(expires)||expires>now+301000||unb64(c.nonce).length!==32||!/^[a-f0-9-]{36}$/.test(c.id))throw Error('The signing challenge did not match this account and device.')
  if(expires<=now)throw new ApiError('conflict','The enrollment challenge expired. Start a fresh challenge.',{status:409,code:'challenge_closed'})
  const proof=concat(utf8('Screen-Track signing enrollment v1\0'),unhex(c.id.replaceAll('-','')),unhex(account.replaceAll('-','')),unhex(id),unb64(public_key.x!),unb64(c.nonce),u64(Math.floor(expires/1000)))
  if(b64(proof)!==c.proof_bytes)throw Error('The server signing proof has an unexpected context.')
  const signature=b64(new Uint8Array(await crypto.subtle.sign('Ed25519',keys.privateKey,proof)))
  await api.request('/api/v1/me/signing-keys','POST',{challenge_id:c.id,signature})
 }catch(error){
  if(renewRequest&&error instanceof ApiError&&error.status===409&&['idempotency_conflict','challenge_closed'].includes(error.code)){
   return enrollIdentity(account,keys,api,await renewRequest())
  }
  throw error
 }
}
export async function uploadFinal(r:LocalRecording,kind:Kind,file:Sealed,api:MediaTransport,save:()=>Promise<void>,signal?:AbortSignal):Promise<void>{
 if(!r.business||!r.admitted)throw Error('Personal or unadmitted company recordings remain local.')
 const output=r.finals[kind]
 if(!output)throw Error('Finish and save this artifact locally before upload.')
 const base=basePath(r)
 const retry=async<T>(operation:()=>Promise<T>):Promise<T>=>{
  for(let attempt=0;;attempt++)try{return await operation()}catch(error){
   if(!(error instanceof ApiError)||![0,429,503,507].includes(error.status)&&error.code!=='upload_busy'||attempt>=3)throw error
   output.state='waiting';output.error=error.message;await save()
   const delay=Math.max(1000*2**attempt,(error.retryAt??0)-Date.now())
   if(delay>60000)throw error
   await sleep(delay,signal)
  }
 }
 try{
  output.state='uploading';delete output.error;await save()
  if(!output.uploadId){
   const intent=await retry(()=>api.request<{id:string;generation:number;chunk_bytes:number}>(base+'/encrypted-uploads','POST',{request_id:file.descriptor.artifact_id,encryption:file.descriptor}))
   if(intent.generation!==1||!Number.isSafeInteger(intent.chunk_bytes)||intent.chunk_bytes<=0||intent.chunk_bytes>16*1024*1024)throw Error('The server returned an unsupported upload generation or chunk limit.')
   output.uploadId=intent.id;output.chunkBytes=intent.chunk_bytes;await save()
  }
  const path=base+'/uploads/'+output.uploadId
  for(let requests=0;requests<4097;requests++){
   const progress=await retry(()=>api.request<Progress>(path))
   if(progress.generation!==1||progress.representation!=='encrypted_v1')throw Error('This upload was replaced or cancelled. Keep the local file.')
   if(progress.state==='ready'&&progress.verification==='ciphertext_signature'){output.state='received';delete output.error;await save();return}
   if(['cancelled','deleted','failed','unavailable','expired'].includes(progress.state))throw Error('Server upload state requires attention: '+progress.state+'. Your local file is retained.')
   const offset=progress.received_bytes
   if(!Number.isSafeInteger(offset)||offset<0||offset>file.bytes.length)throw Error('Invalid authoritative upload offset.')
   if(offset===file.bytes.length)break
   if(progress.state!=='uploading'||(offset%output.chunkBytes!)!==0)throw Error('Upload progress conflicts with the saved artifact.')
   const chunk=file.bytes.slice(offset,offset+output.chunkBytes!)
   output.chunkRequests[String(offset)]??=crypto.randomUUID();await save()
   const checksum=await digest(chunk)
   await retry(()=>api.request(path+'/chunks/'+offset,'PUT',chunk,{'X-Upload-Request-ID':output.chunkRequests[String(offset)],'X-Chunk-SHA256':checksum}))
   chunk.fill(0)
  }
  await retry(()=>api.request(path+'/complete','POST',{request_id:output.completeId}))
  for(let i=0;i<30;i++){
   const p=await retry(()=>api.request<Progress>(path))
   if(p.generation!==1)throw Error('The upload generation changed.')
   if(p.state==='ready'&&p.verification==='ciphertext_signature'){output.state='received';delete output.error;await save();return}
   if(['failed','cancelled','deleted','unavailable','expired'].includes(p.state))throw Error('Server validation requires attention: '+p.state+'.')
   await sleep(1000,signal)
  }
  output.state='waiting';output.error='The server has the bytes; availability is still pending. Retry status later.';await save()
 }catch(error){output.state=error instanceof ApiError&&[0,429,503,507].includes(error.status)?'waiting':'attention';output.error=error instanceof Error?error.message:'Upload failed. Your local file is retained.';await save();throw error}
}
export async function readCiphertext(response:Response,limit=128*1024*1024+4096,options:{signal?:AbortSignal;timeoutMs?:number}={}):Promise<Bytes>{
 if(!response.ok)throw Error('The encrypted recording is unavailable.')
 const controller=new AbortController(),abort=()=>controller.abort(options.signal?.reason)
 options.signal?.addEventListener('abort',abort,{once:true})
 if(options.signal?.aborted)abort()
 const timer=setTimeout(()=>controller.abort(new DOMException('Playback download timed out. Retry from your saved recording.','TimeoutError')),options.timeoutMs??60000)
 try{return await readBounded(response,limit,controller.signal)}
 finally{clearTimeout(timer);options.signal?.removeEventListener('abort',abort)}
}

export type ServerEncryption={encryption:Descriptor;public_key:JsonWebKey;verification:string;state:string}
