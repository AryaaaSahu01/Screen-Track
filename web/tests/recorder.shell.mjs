import {createRequire} from 'node:module'
import {readFile,writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {runInThisContext} from 'node:vm'
import {browserExecutable,origin,evidenceURL,ownBrowser} from './support/browser-configuration.mjs'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE)
const browser=await ownBrowser(chromium.launch({executablePath:browserExecutable,headless:process.env.RECORDER_HEADLESS==='1'})),context=await browser.newContext({viewport:null})
try{
 const root=await context.newPage(),suite=runInThisContext(await readFile(new URL('./shell.browser.js',import.meta.url),'utf8'))
 const result=await suite(root,{origin,evidenceDirectory:fileURLToPath(evidenceURL())})
 await writeFile(evidenceURL('shell-result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result))
}finally{await context.close();await browser.close()}
