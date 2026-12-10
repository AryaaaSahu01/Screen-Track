import assert from 'node:assert/strict'
import {test} from 'node:test'
import {permissions,invitationToken,validInvitationToken,createManagementApi} from '../src/features/management/api.ts'
import {createApi} from '../src/lib/api.ts'
const w='22222222-2222-4222-8222-222222222222',a='11111111-1111-4111-8111-111111111111'
test('permission matrix does not grant directory access from recording access',()=>{
 for(const role of ['owner','coordinator','reviewer','member']){
 const p=permissions({kind:'business',role})
 assert.equal(p.directory,['owner','coordinator'].includes(role))
 assert.equal(p.admin,role==='owner');assert.equal(p.usage,['owner','coordinator'].includes(role))
 }
 assert.equal(permissions({kind:'personal',role:'owner'}).admin,false)
})
test('invitation is32random bytes canonical unpadded base64url with strict trailing bits',()=>{
 const tokens=Array.from({length:20},()=>invitationToken());assert.equal(new Set(tokens).size,20)
 for(const token of tokens){assert.equal(token.length,43);assert.equal(Buffer.from(token,'base64url').length,32);assert.equal(validInvitationToken(token),true)}
 for(const token of ['a'.repeat(43),'A'.repeat(42)+'B','A'.repeat(43)+'=','x', ' '.repeat(43)])assert.equal(validInvitationToken(token),false)
 assert.equal(validInvitationToken('A'.repeat(43)),true)
})
test('privileged methods preserve exact paths/bodies and204 handling',async()=>{
 const calls=[],api=createManagementApi(createApi(async(path,options)=>{calls.push({path,...options});return new Response(null,{status:204})}))
 await api.role(w,a,'reviewer');await api.assignment(w,a,w,true);await api.archive(w);await api.leave(w)
 assert.equal(calls[0].method,'PUT');assert.deepEqual(JSON.parse(calls[0].body),{role:'reviewer'})
 assert.equal(calls[1].path,'/api/v1/workspaces/'+w+'/reviewer-assignments/'+a+'/'+w)
 assert.equal(calls[2].method,'POST');assert.equal(calls[3].method,'POST')
 assert.ok(calls.every(c=>c.credentials==='same-origin'))
})
test('unsafe cursors and owner role promotion are rejected before fetch',async()=>{
 let count=0;const api=createManagementApi(createApi(async()=>{count++;throw Error()}))
 await assert.rejects(api.page(w,'members','not-a-uuid'))
 await assert.rejects(api.page(w,'reviewer-assignments',a))
 await assert.rejects(api.page(w,'audit','-1'))
 await assert.rejects(api.role(w,a,'owner'))
 assert.equal(count,0)
})

test('each supported page sends its canonical cursor and retains the server cursor',async()=>{
 const cursors={members:a,invitations:a,'reviewer-assignments':a+'.'+w,audit:'42'}
 const calls=[],api=createManagementApi(createApi(async path=>{calls.push(path);return Response.json({items:[],next_cursor:new URL(path,'https://example.test').searchParams.get('cursor')})}))
 for(const [kind,cursor] of Object.entries(cursors)){const page=await api.page(w,kind,cursor);assert.equal(page.next_cursor,cursor)}
 assert.ok(calls.every(path=>path.includes('limit=30&cursor=')))
 assert.ok(calls[2].includes('%2E'))
})

test('usage requires the requested UTC month and nonnegative active-time fields',async()=>{
 const value={month:'2026-12',used_ms:1,reserved_ms:2,open_reservations:1,monthly_limit_ms:3,session_limit_ms:3}
 const api=createManagementApi(createApi(async()=>Response.json(value)))
 assert.equal((await api.usage(w,'2026-12')).used_ms,1)
 value.month='2026-11';await assert.rejects(api.usage(w,'2026-12'))
 value.month='2026-12';value.reserved_ms=-1;await assert.rejects(api.usage(w,'2026-12'))
})
