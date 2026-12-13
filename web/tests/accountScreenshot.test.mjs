import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import vm from 'node:vm'
import {validateRegistrationPreview} from '../scripts/build-auth-theme.mjs'

test('provider stays dark without changing the authenticated application preference',async()=>{
 const source=await readFile(new URL('../public/account-theme.js',import.meta.url),'utf8')
 const classes=new Set(['login-pf']);let writes=0
 const root={dataset:{themePreference:'light',theme:'light'},style:{},classList:{contains:v=>classes.has(v),add:v=>classes.add(v)}}
 const document={documentElement:root,cookie:'screen_track_presentation_theme=light',querySelectorAll:()=>[],addEventListener:()=>{}}
 vm.runInNewContext(source,{document,location:{hash:'',pathname:'/',search:'',protocol:'http:'},localStorage:{getItem:()=> 'light',setItem:()=>writes++},matchMedia:()=>({matches:false,addEventListener:()=>{}}),URLSearchParams})
 assert.ok(classes.has('pf-v5-theme-dark'),'Provider must use the reference dark theme even with a light app preference')
 assert.equal(writes,0);assert.equal(root.dataset.themePreference,'light');assert.equal(document.cookie,'screen_track_presentation_theme=light')
})

test('theme-owned registration preview cannot collect or submit credentials',async()=>{
 const html=await readFile(new URL('../../server/dev/themes/screen-track/login/registration-preview.html',import.meta.url),'utf8')
 const controls=[...html.matchAll(/<(input|button)\b[^>]*>/g)].map(m=>m[0])
 assert.ok(controls.length>=7,'Include the pinned provider default profile and passwords')
 for(const control of controls)assert.match(control,/\bdisabled\b/)
 assert.match(html,/<form\b[^>]*method="dialog"/)
 assert.doesNotMatch(html,/\b(?:action|formaction|name|value|on\w+)\s*=/i)
 assert.doesNotMatch(html,/<(?:script|iframe|link)\b/i)
 assert.equal((html.match(/role="status"/g)||[]).length,1)
 assert.equal(validateRegistrationPreview(html),html)
 for(const changed of [html.replace('disabled required','required'),html.replace('method="dialog"','action="/api/v1/auth/register"'),html+'<script>alert(1)</script>',html.replace('autocomplete="off"','name="password"'),html.replace('autocomplete="off"','oninput="collect()"')])assert.throws(()=>validateRegistrationPreview(changed),/must remain inert/)
 for(const label of ['Email','Username','First name','Last name','Password','Confirm password','Sign Up'])assert.ok(html.includes(label))
})
