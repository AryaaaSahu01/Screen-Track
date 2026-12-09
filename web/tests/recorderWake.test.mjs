import assert from 'node:assert/strict'
import {test} from 'node:test'
const mod=await import('../src/features/recorder/activityTime.ts').catch(()=>({}))
test('wake discontinuity cannot charge a closed/sleep interval as captured active time',()=>{
 assert.equal(typeof mod.activityTime,'function','wake-aware source adapter is missing')
 let t=0;const now=mod.activityTime(()=>t)
 assert.equal(now(),0);t=100;assert.equal(now(),100);t=600100;assert.equal(now(),100);t=600200;assert.equal(now(),200)
})
