import assert from 'node:assert/strict'
import {test} from 'node:test'
const api=await import('../src/features/recorder/storage.ts').catch(()=>({}))
test('durable account-scoped repository exists independently of a mounted preview',()=>{
 assert.equal(typeof api.LocalRepository,'function','encrypted browser persistence is missing')
})
