import test from 'node:test'
import assert from 'node:assert/strict'
import {parseConfiguration} from './support/run-recorder.mjs'
test('packaging suite may borrow the actual loopback app without fixture/server ownership',()=>{
 const c=parseConfiguration(['--suites','assets','--app-url','http://localhost:8080'])
 assert.deepEqual(c.suites,['assets']);assert.equal(c['app-url'],'http://localhost:8080')
 assert.throws(()=>parseConfiguration(['--suites','assets','--app-url','https://foreign.invalid']))
 assert.throws(()=>parseConfiguration(['--suites','live','--app-url','http://localhost:8080']))
})
