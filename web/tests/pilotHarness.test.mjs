import test from 'node:test'
import assert from 'node:assert/strict'
import {parseConfiguration} from './support/run-recorder.mjs'
test('packaging suite may borrow the actual loopback app without fixture/server ownership',()=>{
 const c=parseConfiguration(['--suites','assets','--app-url','http://localhost:8080'])
 assert.deepEqual(c.suites,['assets']);assert.equal(c['app-url'],'http://localhost:8080')
 assert.throws(()=>parseConfiguration(['--suites','assets','--app-url','https://foreign.invalid']))
 assert.throws(()=>parseConfiguration(['--suites','live','--app-url','http://localhost:8080']))
})

test('readiness and provider suites reject a standalone static host and keep help usable',()=>{
 for(const suite of ['assets','pilot','assets,pilot','account-provider','auth-design']){
  assert.throws(()=>parseConfiguration(['--suites',suite]),/require.*--app-url/)
  assert.equal(parseConfiguration(['--suites',suite,'--app-url','http://localhost:8080']).suites.length,suite.split(',').length)
  assert.equal(parseConfiguration(['--help','--suites',suite]).help,true)
 }
})

test('signup UI may use an owned test host or borrow a loopback built/dev host without changing ownership',()=>{
 assert.deepEqual(parseConfiguration(['--suites','signup']).suites,['signup'])
 assert.equal(parseConfiguration(['--suites','signup','--app-url','http://localhost:8080']).suites[0],'signup')
 assert.throws(()=>parseConfiguration(['--suites','signup','--app-url','https://foreign.invalid']))
 assert.throws(()=>parseConfiguration(['--suites','signup,live','--app-url','http://localhost:8080']))
})
