// Encrypted artifact v1: identical transcripts to the Go backend; never send client keys.
export type Bytes = Uint8Array<ArrayBuffer>
export type Kind = 'fast' | 'screenshots'
export type Binding = { account_id:string; workspace_id:string; recording_id:string; artifact:Kind; artifact_id?:string }
export type Envelope = {version:1;algorithm:'A256GCMKW';wrapping_key_id:string;nonce:string;ciphertext:string}
export type Descriptor = Binding & {artifact_id:string;format_version:1;aead:'A256GCM';signature_algorithm:'Ed25519';generation:1;signing_key_id:string;ciphertext_bytes:number;ciphertext_sha256:string;segment_bytes:1048576;nonce_prefix:string;private_metadata:string;key_envelopes:Envelope[];signature:string}
export type Identity = { privateKey:CryptoKey; publicKey:JsonWebKey; wrapping:CryptoKey; id:string }
export type Sealed = {descriptor:Descriptor;bytes:Bytes}
export const utf8=(s:string):Bytes=>new TextEncoder().encode(s)
export const hex=(b:Uint8Array)=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('')
export function unhex(s:string):Bytes { if(!/^(?:[0-9a-f]{2})+$/.test(s))throw Error('Invalid hexadecimal encoding.');return Uint8Array.from(s.match(/../g)!,x=>parseInt(x,16)) }
export const b64=(b:Uint8Array)=>btoa(Array.from(b,x=>String.fromCharCode(x)).join('')).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
export function unb64(s:string):Bytes {
 if(typeof s!=='string'||!/^[\w-]*$/.test(s)||s.length>12000)throw Error('Invalid base64url encoding.')
 const b=Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0))
 if(b64(b)!==s)throw Error('Noncanonical base64url encoding.')
 return b
}
export function concat(...parts:Uint8Array[]):Bytes {const out=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let at=0;for(const p of parts){out.set(p,at);at+=p.length}return out}
export function u32(n:number):Bytes {const b=new Uint8Array(4);new DataView(b.buffer).setUint32(0,n);return b}
export function u64(n:number):Bytes {const b=new Uint8Array(8);new DataView(b.buffer).setBigUint64(0,BigInt(n));return b}
const uuid=(s:string)=>{if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s)||/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(s))throw Error('Invalid context identifier.');return unhex(s.replaceAll('-',''))}
export const digest=async(b:Bytes)=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',b)))
export const MAX_FILE=128*1024*1024, SEGMENT=1048576
export function context(d:Descriptor):Bytes {
 if(d.format_version!==1||d.aead!=='A256GCM'||d.signature_algorithm!=='Ed25519'||d.generation!==1||d.segment_bytes!==SEGMENT||!['fast','screenshots'].includes(d.artifact)||!Number.isSafeInteger(d.ciphertext_bytes)||d.ciphertext_bytes<=16||d.ciphertext_bytes>MAX_FILE+4096||!/^[a-f0-9]{64}$/.test(d.signing_key_id)||unb64(d.nonce_prefix).length!==8)throw Error('Unsupported encrypted artifact format.')
 return concat(utf8('Screen-Track encrypted artifact context v1\0'),...['account_id','workspace_id','recording_id','artifact_id'].map(k=>uuid(d[k as keyof Binding] as string)),Uint8Array.of(d.artifact==='fast'?1:2),u64(d.generation),unhex(d.signing_key_id),u64(d.ciphertext_bytes),u32(d.segment_bytes),unb64(d.nonce_prefix))
}
export const nonce=(d:Descriptor,i:number)=>concat(unb64(d.nonce_prefix),u32(i))
export const mediaAAD=(d:Descriptor,i:number,length:number)=>concat(utf8('Screen-Track media segment v1\0'),context(d),u32(i),u32(length))
export const metadataAAD=(d:Descriptor)=>concat(utf8('Screen-Track private metadata v1\0'),context(d))
export const envelopeAAD=(d:Descriptor,i:number,id:string)=>concat(utf8('Screen-Track client key envelope v1\0'),context(d),u32(i),unhex(id))
export function signatureBytes(d:Descriptor):Bytes {
 const meta=unb64(d.private_metadata)
 if(meta.length<17||meta.length>8192||!/^[a-f0-9]{64}$/.test(d.ciphertext_sha256)||!Array.isArray(d.key_envelopes)||d.key_envelopes.length>4||new Set(d.key_envelopes.map(e=>e.wrapping_key_id)).size!==d.key_envelopes.length)throw Error('Invalid encrypted manifest.')
 for(const e of d.key_envelopes)if(e.version!==1||e.algorithm!=='A256GCMKW'||!/^[a-f0-9]{64}$/.test(e.wrapping_key_id)||unb64(e.nonce).length!==12||unb64(e.ciphertext).length!==48)throw Error('Invalid key envelope.')
 return concat(utf8('Screen-Track encrypted artifact signature v1\0'),context(d),unhex(d.ciphertext_sha256),u32(meta.length),meta,Uint8Array.of(d.key_envelopes.length),...d.key_envelopes.flatMap(e=>[unhex(e.wrapping_key_id),unb64(e.nonce),unb64(e.ciphertext)]))
}
export async function newIdentity():Promise<Identity>{
 const pair=await crypto.subtle.generateKey('Ed25519',false,['sign','verify']) as CryptoKeyPair
 return {privateKey:pair.privateKey,publicKey:await crypto.subtle.exportKey('jwk',pair.publicKey),wrapping:await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']),id:hex(crypto.getRandomValues(new Uint8Array(32)))}
}
export async function signerId(keys:Pick<Identity,'publicKey'>){return digest(unb64(keys.publicKey.x!))}
export async function sealArtifact(bytes:Bytes,metadata:unknown,binding:Binding,keys:Identity):Promise<Sealed>{
 if(!bytes.length||bytes.length>MAX_FILE)throw Error('The local artifact exceeds the supported size.')
 const raw=crypto.getRandomValues(new Uint8Array(32)),meta=utf8(JSON.stringify(metadata))
 if(meta.length>8176)throw Error('Private metadata exceeds the supported size.')
 const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt'])
 const d:Descriptor={...binding,artifact_id:binding.artifact_id??crypto.randomUUID(),format_version:1,aead:'A256GCM',signature_algorithm:'Ed25519',generation:1,signing_key_id:await signerId(keys),ciphertext_bytes:bytes.length+16*Math.ceil(bytes.length/SEGMENT),ciphertext_sha256:'',segment_bytes:SEGMENT,nonce_prefix:b64(crypto.getRandomValues(new Uint8Array(8))),private_metadata:'',key_envelopes:[],signature:''}
 const output=new Uint8Array(d.ciphertext_bytes);let at=0
 for(let offset=0,i=1;offset<bytes.length;offset+=SEGMENT,i++){const part=bytes.slice(offset,offset+SEGMENT);const enc=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce(d,i),additionalData:mediaAAD(d,i,part.length),tagLength:128},key,part));output.set(enc,at);at+=enc.length}
 d.ciphertext_sha256=await digest(output)
 d.private_metadata=b64(new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce(d,0),additionalData:metadataAAD(d),tagLength:128},key,meta)))
 const wrapNonce=crypto.getRandomValues(new Uint8Array(12))
 try {d.key_envelopes=[{version:1,algorithm:'A256GCMKW',wrapping_key_id:keys.id,nonce:b64(wrapNonce),ciphertext:b64(new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv:wrapNonce,additionalData:envelopeAAD(d,0,keys.id),tagLength:128},keys.wrapping,raw)))}]}finally{raw.fill(0);meta.fill(0)}
 d.signature=b64(new Uint8Array(await crypto.subtle.sign('Ed25519',keys.privateKey,signatureBytes(d))))
 return {descriptor:d,bytes:output}
}
export async function verifyArtifact(d:Descriptor,bytes:Bytes,publicKey:JsonWebKey,expected:Binding):Promise<void>{
 for(const name of ['account_id','workspace_id','recording_id','artifact','artifact_id'] as const)if(expected[name]!==undefined&&d[name]!==expected[name])throw Error('This encrypted object belongs to another context.')
 if(d.signing_key_id!==await digest(unb64(publicKey.x!))||bytes.length!==d.ciphertext_bytes||await digest(bytes)!==d.ciphertext_sha256)throw Error('Encrypted object identity, size or checksum failed.')
 const key=await crypto.subtle.importKey('raw',unb64(publicKey.x!),'Ed25519',false,['verify'])
 if(unb64(d.signature).length!==64||!await crypto.subtle.verify('Ed25519',key,unb64(d.signature),signatureBytes(d)))throw Error('The recording signature is invalid.')
}
export async function openArtifact(d:Descriptor,bytes:Bytes,keys:Pick<Identity,'publicKey'|'wrapping'|'id'>,expected:Binding):Promise<{bytes:Bytes;metadata:Bytes}>{
 await verifyArtifact(d,bytes,keys.publicKey,expected)
 const index=d.key_envelopes.findIndex(e=>e.wrapping_key_id===keys.id)
 if(index<0)throw Error('This browser does not hold the recording recovery key.')
 const e=d.key_envelopes[index]
 const raw=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(e.nonce),additionalData:envelopeAAD(d,index,keys.id),tagLength:128},keys.wrapping,unb64(e.ciphertext)))
 let key:CryptoKey
 try{key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['decrypt'])}finally{raw.fill(0)}
 const plainLength=bytes.length-16*Math.ceil(bytes.length/(SEGMENT+16))
 if(plainLength<=0||bytes.length%(SEGMENT+16)>0&&bytes.length%(SEGMENT+16)<=16)throw Error('Truncated encrypted segment.')
 const output=new Uint8Array(plainLength);let at=0
 try{
 for(let offset=0,i=1;offset<bytes.length;offset+=SEGMENT+16,i++){const part=bytes.slice(offset,offset+SEGMENT+16);const plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:nonce(d,i),additionalData:mediaAAD(d,i,part.length-16),tagLength:128},key,part));output.set(plain,at);at+=plain.length;plain.fill(0)}
 const metadata=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:nonce(d,0),additionalData:metadataAAD(d),tagLength:128},key,unb64(d.private_metadata)))
 return {bytes:output,metadata}
 }catch(error){output.fill(0);throw error}
}
export function pack(file:Sealed):Blob {const head=utf8(JSON.stringify(file.descriptor));if(head.length>32768)throw Error('Manifest too large.');return new Blob([utf8('STE1'),u32(head.length),head,file.bytes],{type:'application/vnd.screen-track.encrypted'})}
export async function unpack(blob:Blob):Promise<Sealed>{
 if(blob.size>MAX_FILE+40000||blob.size<9)throw Error('Unsupported encrypted package size.')
 const header=new Uint8Array(await blob.slice(0,8).arrayBuffer()),length=new DataView(header.buffer).getUint32(4)
 if(new TextDecoder().decode(header.slice(0,4))!=='STE1'||length>32768||length<1||blob.size<=length+8)throw Error('Invalid encrypted package.')
 return {descriptor:JSON.parse(await blob.slice(8,8+length).text()) as Descriptor,bytes:new Uint8Array(await blob.slice(8+length).arrayBuffer())}
}
