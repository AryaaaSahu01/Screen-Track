import assert from 'node:assert/strict'
import {test} from 'node:test'
import * as api from '../src/features/recorder/transport.ts'
test('lease deadline uses authoritative response time rather than the desktop wall clock',()=>{
 assert.equal(typeof api.leaseRemaining,'function','server-clock lease estimation is missing')
 const server=Date.UTC(2026,11,9,8,0,0)
 const capture={lease_until:new Date(server+60000).toISOString(),[api.responseTiming]:{serverMS:server,transitMS:100}}
 const old=Date.now;Date.now=()=>server+3600000
 try{assert.equal(api.leaseRemaining(capture),57900)}finally{Date.now=old}
 assert.throws(()=>api.leaseRemaining({lease_until:capture.lease_until}),/clock|time/i)
})
