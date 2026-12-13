import{test}from'node:test'
import assert from'node:assert/strict'
import{readFile}from'node:fs/promises'
import vm from'node:vm'
import{accountNavigationURL}from'../src/lib/accountNavigation.ts'
import{buildAuthTheme}from'../scripts/build-auth-theme.mjs'

test('presentation cookie survives unavailable localStorage and return links carry only the validated theme',async()=>{
 const source=await readFile(new URL('../public/account-theme.js',import.meta.url),'utf8')
 const handlers=new Map(),link={href:'http://localhost:8080/'}
 const document={documentElement:{dataset:{}},cookie:'screen_track_presentation_theme=dark',querySelectorAll:selector=>selector==='#back-to-app'?[link]:[],addEventListener:(key,fn)=>handlers.set(key,fn)}
 vm.runInNewContext(source,{document,location:{hash:'',pathname:'/',search:'',protocol:'http:'},history:{replaceState:()=>{}},localStorage:{getItem(){throw Error('Denied')},setItem(){throw Error('Denied')}},matchMedia:()=>({matches:false,addEventListener:()=>{}}),URLSearchParams,URL})
 assert.equal(document.documentElement.dataset.themePreference,'dark')
 assert.equal(link.href,'http://localhost:8080/#app_theme=dark')
 handlers.get('screen-track-theme')({detail:'light'});assert.equal(link.href,'http://localhost:8080/#app_theme=light')
})

test('provider outputs exactly match the canonical account assets and bridge',async()=>{await buildAuthTheme({check:true})})
test('theme bridge accepts only presentation values and never navigates or invokes an API',async()=>{
 const source=await readFile(new URL('../public/account-theme.js',import.meta.url),'utf8')
 for(const incoming of ['dark','light','system','javascript:alert(1)','owner','%22%3E']){
  const listeners=new Map(),values=new Map();let replaced,network=0
  const document={documentElement:{dataset:{}},cookie:'',querySelectorAll:()=>[],addEventListener:(key,fn)=>listeners.set(key,fn)}
  const sandbox={document,location:{hash:'#app_theme='+incoming,pathname:'/signup',search:'',protocol:'http:'},history:{replaceState:(_a,_b,value)=>{replaced=value}},localStorage:{getItem:()=>null,setItem:(k,v)=>values.set(k,v)},matchMedia:()=>({matches:false,addEventListener:()=>{}}),URLSearchParams,fetch:()=>{network++;throw Error('No theme API allowed')}}
  vm.runInNewContext(source,sandbox)
  const expected=['dark','light','system'].includes(incoming)?incoming:'system'
  assert.equal(document.documentElement.dataset.themePreference,expected);assert.equal(network,0)
  if(expected===incoming)assert.equal(replaced,'/signup')
  listeners.get('screen-track-theme')({detail:'owner'});assert.equal(document.documentElement.dataset.themePreference,expected)
  listeners.get('screen-track-theme')({detail:'dark'});assert.equal(document.documentElement.dataset.theme,'dark')
 }
})
test('presentation storage failure never prevents theme rendering',async()=>{
 const source=await readFile(new URL('../public/account-theme.js',import.meta.url),'utf8')
 const document={documentElement:{dataset:{}},get cookie(){throw Error('Denied')},set cookie(_v){throw Error('Denied')},querySelectorAll:()=>[],addEventListener:()=>{}}
 vm.runInNewContext(source,{document,location:{hash:'',pathname:'/',search:'',protocol:'http:'},history:{replaceState:()=>{}},localStorage:{getItem(){throw Error('Denied')}},matchMedia:()=>({matches:true,addEventListener:()=>{}}),URLSearchParams})
 assert.equal(document.documentElement.dataset.theme,'dark')
})
test('full document account URL adds only an allowed preference and retains server URL authority',()=>{
 const prior=globalThis.document
 try{
  globalThis.document={documentElement:{dataset:{themePreference:'dark'}}}
  assert.equal(accountNavigationURL('/api/v1/auth/login'),'/api/v1/auth/login#app_theme=dark')
  assert.equal(accountNavigationURL('https://provider.example/authorize?state=opaque'),'https://provider.example/authorize?state=opaque#app_theme=dark')
  assert.equal(accountNavigationURL('https://provider.example/a#existing'),'https://provider.example/a#existing')
  globalThis.document.documentElement.dataset.themePreference='administrator'
  assert.equal(accountNavigationURL('/api/v1/auth/login'),'/api/v1/auth/login')
 }finally{globalThis.document=prior}
})
