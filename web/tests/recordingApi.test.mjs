import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createRecordingApi} from '../src/features/history/api.ts'
import {createApi} from '../src/lib/api.ts'
const w='22222222-2222-4222-8222-222222222222',id='33333333-3333-4333-8333-333333333333',account='11111111-1111-4111-8111-111111111111'
const record={id,workspace_id:w,account_id:account,mode:'both',status:'local_finalized',active_ms:32000,started_at:'2024-02-29T12:00:00Z',closed_at:'2024-02-29T12:01:00Z',cloud_available:true,cloud_playable:false,media_protection:'encrypted_v1'}
test('business history uses opaque cursor and exclusive date/month filters through existing boundary',async()=>{
 let url
 const api=createRecordingApi(createApi(async path=>{url=new URL(path,'http://local');return new Response(JSON.stringify({items:[record],next_cursor:'opaque_cursor'}),{headers:{'Content-Type':'application/json'}})}))
 assert.equal((await api.recordings(w,{month:'2024-02',cursor:'opaque_cursor',limit:20})).items[0].mode,'both')
 assert.equal(url.searchParams.get('month'),'2024-02');assert.equal(url.searchParams.get('cursor'),'opaque_cursor')
 await assert.rejects(api.recordings(w,{date:'2024-02-29',month:'2024-02'}),/either|date|month/i)
})
test('calendar verifies requested month/timezone/day/count shape; foreign workspace data fails closed',async()=>{
 let payload={month:'2024-02',time_zone:'UTC',days:[{day:'2024-02-29',sessions:2}]}
 const api=createRecordingApi(createApi(async()=>new Response(JSON.stringify(payload),{headers:{'Content-Type':'application/json'}})))
 assert.equal((await api.calendar(w,'2024-02')).days[0].sessions,2)
 for(const bad of [{...payload,month:'2024-03'},{...payload,days:[{day:'2024-02-30',sessions:1}]},{...payload,days:[{day:'2024-02-29',sessions:-1}]}]){payload=bad;await assert.rejects(api.calendar(w,'2024-02'),error=>error.kind==='invalid_response')}
 payload={items:[{...record,workspace_id:account}]};await assert.rejects(api.recordings(w,{}),error=>error.kind==='invalid_response')
})
test('detail and media HEAD are private same-origin requests; encrypted cloud_playable=false remains valid',async()=>{
 const requests=[]
 const api=createRecordingApi(createApi(async(path,options)=>{requests.push({path,...options});return options.method==='HEAD'?new Response(null,{status:200}):new Response(JSON.stringify(record),{headers:{'Content-Type':'application/json'}})}))
 assert.equal((await api.recording(w,id)).cloud_playable,false)
 assert.equal(await api.mediaHead(w,id,'fast'),'/api/v1/workspaces/'+w+'/recordings/'+id+'/media/fast')
 assert.equal(requests[1].method,'HEAD');assert.equal(requests[1].credentials,'same-origin')
})
