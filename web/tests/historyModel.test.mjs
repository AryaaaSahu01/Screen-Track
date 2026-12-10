import assert from 'node:assert/strict'
import {test} from 'node:test'
import {calendarDays,changeMonth,moveDay,dayInZone,completedLocal,localCounts,mergeRecordings,visibleRecordings,recordName} from '../src/features/history/model.ts'
const account='11111111-1111-4111-8111-111111111111',workspace={id:'22222222-2222-4222-8222-222222222222',kind:'personal',time_zone:'America/Los_Angeles',name:'Personal'}
const local=(id,extra={})=>({record:{id,accountId:account,workspaceId:workspace.id,workspaceName:'Personal',business:false,mode:'both',phase:'saved',activeMs:31000,createdAt:'2024-03-01T00:30:00Z',finals:{fast:{frames:31,duration:31/30,file:{bytes:200}}},...extra},destination:{label:'Private',directory:null}})
test('calendar handles leap days, year boundaries and a stable Monday-first month grid',()=>{
 assert.equal(calendarDays('2024-02').filter(Boolean).length,29);assert.equal(calendarDays('2100-02').filter(Boolean).length,28)
 assert.equal(calendarDays('2024-01')[0],'2024-01-01');assert.equal(calendarDays('2024-02').length,42)
 assert.equal(changeMonth('2024-12',1),'2025-01');assert.equal(changeMonth('2024-01',-1),'2023-12')
 assert.equal(moveDay('2024-03-01',-1),'2024-02-29');assert.equal(moveDay('2025-01-01',-1),'2024-12-31')
 assert.throws(()=>calendarDays('2024-13'));assert.throws(()=>calendarDays('2024-2'))
})
test('workspace timezone determines the recording day, including DST/year boundaries',()=>{
 assert.equal(dayInZone('2024-03-01T00:30:00Z','America/Los_Angeles'),'2024-02-29')
 assert.equal(dayInZone('2024-12-31T23:40:00Z','Asia/Kolkata'),'2025-01-01')
 assert.equal(dayInZone('2024-03-10T10:01:00Z','America/Los_Angeles'),'2024-03-10')
 assert.throws(()=>dayInZone('2024-01-01','Invalid/Zone'))
})
test('personal count is a completed local session, Both once; empty/interrupted/finalizing and foreign scopes excluded',()=>{
 const entries=[local('a'),local('b',{phase:'attention'}),local('c',{finals:{}}),local('d',{activeMs:0}),local('e',{phase:'interrupted'}),local('f',{phase:'finalizing'}),local('g',{workspaceId:'other'}),local('h',{accountId:'other'})]
 assert.equal(completedLocal(entries[0].record),true)
 assert.deepEqual(localCounts(entries,account,workspace,'2024-02'),{'2024-02-29':2})
 assert.deepEqual(localCounts(entries,account,workspace,'2024-03'),{})
})
test('merge deduplicates business Both by full identity and retains server authority and local recovery',()=>{
 const w={...workspace,kind:'business'},entry=local('id',{business:true})
 const server={id:'id',workspace_id:w.id,account_id:account,mode:'both',status:'local_finalized',active_ms:29000,started_at:entry.record.createdAt,cloud_available:true,cloud_playable:false,media_protection:'encrypted_v1'}
 const rows=mergeRecordings(account,w,[entry,local('foreign',{accountId:'other',business:true})],[server,server,{...server,workspace_id:'other',id:'outside'}])
 assert.equal(rows.length,1);assert.equal(rows[0].activeMs,29000);assert.equal(rows[0].local,entry);assert.equal(rows[0].server.cloud_available,true)
})
test('history filtering uses selected timezone/month/date and searches only supplied scoped rows',()=>{
 const rows=mergeRecordings(account,workspace,[local('a'),local('b',{createdAt:'2024-03-05T12:00:00Z',mode:'fast'})],[])
 assert.equal(visibleRecordings(rows,{month:'2024-02',date:null,query:'',mode:'all',timeZone:workspace.time_zone}).length,1)
 assert.equal(visibleRecordings(rows,{month:'2024-03',date:'2024-03-05',query:'fast',mode:'all',timeZone:workspace.time_zone}).length,1)
 assert.equal(visibleRecordings(rows,{month:'2024-03',date:null,query:'Invented project',mode:'all',timeZone:workspace.time_zone}).length,0)
 assert.match(recordName(rows[0],workspace.time_zone),/Recording/);assert.doesNotMatch(recordName(rows[0],workspace.time_zone),/project/i)
})
