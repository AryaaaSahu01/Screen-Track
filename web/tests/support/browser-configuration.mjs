import {mkdir} from 'node:fs/promises'
import {resolve,sep} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
export const browserExecutable=process.env.SCREEN_TRACK_BROWSER||process.env.SCREEN_TRACK_CHROME
if(!browserExecutable)throw Error('Set SCREEN_TRACK_BROWSER to an existing Chrome/Edge executable, or use tests/support/run-recorder.mjs --help. No browser is downloaded.')
export const origin=process.env.RECORDER_ORIGIN||'http://127.0.0.1:4173'
const url=new URL(origin)
if(!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.protocol!=='http:')throw Error('RECORDER_ORIGIN must be an isolated loopback HTTP origin')
const directory=resolve(process.env.RECORDER_EVIDENCE||fileURLToPath(new URL('../../../tmp/recorder/',import.meta.url)))
await mkdir(directory,{recursive:true})
export function evidenceURL(name=''){return pathToFileURL(resolve(directory,name)+(name?'':sep))}
const resources=new Set()
export function ownBrowser(browser){resources.add(browser);return browser}
let closing=false
async function shutdown(){
 if(closing)return;closing=true
 const forced=setTimeout(()=>process.exit(2),8000)
 await Promise.allSettled([...resources].map(async resource=>(await resource).close()))
 clearTimeout(forced);process.exit(2)
}
process.on('message',message=>{if(message?.type==='recorder-test-stop')void shutdown()})
process.on('SIGINT',()=>void shutdown());process.on('SIGTERM',()=>void shutdown())
// Keep cooperative cancellation available without retaining a finished test process.
process.channel?.unref()
