// Browser-compatible test-vector consumer, not production recorder/key custody.
// All keys in v1.json are deliberately PUBLIC synthetic test fixtures.
export const utf8=s=>new TextEncoder().encode(s)
export const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('')
export const unhex=s=>Uint8Array.from(s.match(/../g)||[],x=>parseInt(x,16))
export const b64=b=>btoa(String.fromCharCode(...b)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
export const unb64=s=>Uint8Array.from(atob(s.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0))
export function concat(...parts){const out=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let at=0;for(const p of parts){out.set(p,at);at+=p.length}return out}
export function u32(n){const b=new Uint8Array(4);new DataView(b.buffer).setUint32(0,n);return b}
export function u64(n){const b=new Uint8Array(8);new DataView(b.buffer).setBigUint64(0,BigInt(n));return b}
export function context(d){
 if(d.format_version!==1||d.aead!=='A256GCM'||d.signature_algorithm!=='Ed25519'||d.generation!==1||d.segment_bytes!==1048576)throw Error('unsupported format')
 return concat(utf8('Screen-Track encrypted artifact context v1\0'),...['account_id','workspace_id','recording_id','artifact_id'].map(k=>unhex(d[k].replaceAll('-',''))),Uint8Array.of(d.artifact==='fast'?1:2),u64(d.generation),unhex(d.signing_key_id),u64(d.ciphertext_bytes),u32(d.segment_bytes),unb64(d.nonce_prefix))
}
export function signatureBytes(d){return concat(utf8('Screen-Track encrypted artifact signature v1\0'),context(d),unhex(d.ciphertext_sha256),u32(unb64(d.private_metadata).length),unb64(d.private_metadata),Uint8Array.of(d.key_envelopes.length),...d.key_envelopes.flatMap(e=>[unhex(e.wrapping_key_id),unb64(e.nonce),unb64(e.ciphertext)]))}
export const mediaAAD=(d,i,length)=>concat(utf8('Screen-Track media segment v1\0'),context(d),u32(i),u32(length))
export const metadataAAD=d=>concat(utf8('Screen-Track private metadata v1\0'),context(d))
export const envelopeAAD=(d,i,id)=>concat(utf8('Screen-Track client key envelope v1\0'),context(d),u32(i),unhex(id))
export const nonce=(d,i)=>concat(unb64(d.nonce_prefix),u32(i))
export function enrollmentBytes(c){return concat(utf8('Screen-Track signing enrollment v1\0'),unhex(c.id.replaceAll('-','')),unhex(c.account_id.replaceAll('-','')),unhex(c.key_id),unb64(c.public_key.x),unb64(c.nonce),u64(c.expires_unix_seconds))}
export async function checkVector(v){
 const d=v.descriptor,check=(ok,why)=>{if(!ok)throw Error(why)}
 check(hex(context(d))===v.context_hex,'context bytes mismatch')
 check(hex(signatureBytes(d))===v.signature_bytes_hex,'signature transcript mismatch')
 const signer=await crypto.subtle.importKey('raw',unb64(v.public_key.x),'Ed25519',false,['verify'])
 check(await crypto.subtle.verify('Ed25519',signer,unb64(d.signature),signatureBytes(d)),'valid signature rejected')
 const content=unb64(v.ciphertext),key=await crypto.subtle.importKey('raw',unhex(v.public_test_content_key_hex),'AES-GCM',false,['decrypt'])
 check(hex(new Uint8Array(await crypto.subtle.digest('SHA-256',content)))===d.ciphertext_sha256,'ciphertext digest mismatch')
 const plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:nonce(d,1),additionalData:mediaAAD(d,1,content.length-16),tagLength:128},key,content))
 check(hex(plain)===v.plaintext_hex,'media plaintext mismatch')
 const meta=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:nonce(d,0),additionalData:metadataAAD(d),tagLength:128},key,unb64(d.private_metadata)))
 check(hex(meta)===v.metadata_plaintext_hex,'private metadata mismatch')
 const wrapping=await crypto.subtle.importKey('raw',unhex(v.public_test_wrapping_key_hex),'AES-GCM',false,['decrypt'])
 const e=d.key_envelopes[0],unwrapped=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(e.nonce),additionalData:envelopeAAD(d,0,e.wrapping_key_id),tagLength:128},wrapping,unb64(e.ciphertext)))
 check(hex(unwrapped)===v.public_test_content_key_hex,'self-held key envelope mismatch')
 const mustReject=async(p,why)=>{try{await p}catch{return}throw Error(why)}
 const changed=content.slice();changed[0]^=1
 await mustReject(crypto.subtle.decrypt({name:'AES-GCM',iv:nonce(d,1),additionalData:mediaAAD(d,1,changed.length-16),tagLength:128},key,changed),'changed ciphertext accepted')
 const changedMetadata=unb64(d.private_metadata);changedMetadata[0]^=1
 await mustReject(crypto.subtle.decrypt({name:'AES-GCM',iv:nonce(d,0),additionalData:metadataAAD(d),tagLength:128},key,changedMetadata),'changed metadata accepted')
 const changedEnvelope=unb64(e.ciphertext);changedEnvelope[0]^=1
 await mustReject(crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(e.nonce),additionalData:envelopeAAD(d,0,e.wrapping_key_id),tagLength:128},wrapping,changedEnvelope),'changed envelope accepted')
 const substitute={...d,recording_id:'ffffffff-ffff-4fff-8fff-ffffffffffff'}
 check(!await crypto.subtle.verify('Ed25519',signer,unb64(d.signature),signatureBytes(substitute)),'substituted context signature accepted')
 await mustReject(crypto.subtle.decrypt({name:'AES-GCM',iv:nonce(d,1),additionalData:mediaAAD(substitute,1,content.length-16),tagLength:128},key,content),'substituted context decrypted')
 const invalidSignature=unb64(d.signature);invalidSignature[0]^=1
 check(!await crypto.subtle.verify('Ed25519',signer,invalidSignature,signatureBytes(d)),'forged signature accepted')
 check(hex(enrollmentBytes(v.enrollment))===v.enrollment_bytes_hex,'enrollment transcript mismatch')
 check(await crypto.subtle.verify('Ed25519',signer,unb64(v.enrollment.signature),enrollmentBytes(v.enrollment)),'enrollment vector rejected')
 return {context:true,signature:true,ciphertextDigest:true,mediaDecrypted:true,metadataDecrypted:true,selfEnvelopeDecrypted:true,ciphertextTamperRejected:true,metadataTamperRejected:true,envelopeTamperRejected:true,contextSubstitutionRejected:true,forgedSignatureRejected:true,enrollment:true}
}
