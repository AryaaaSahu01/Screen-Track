import {readFile,readdir} from 'node:fs/promises'
import type {Plugin} from 'vite'
export function recorderAssets():Plugin{
 const prefix='/recorder-assets/'
 let files:Map<string,Buffer>
 async function assets(){
  if(files)return files
  files=new Map()
  for(const [name,directory] of [['ffmpeg','./node_modules/@ffmpeg/ffmpeg/dist/esm/'],['core','./node_modules/@ffmpeg/core/dist/esm/']]){
   const url=new URL(directory,import.meta.url)
   for(const file of await readdir(url))if(file.endsWith('.js')||file.endsWith('.wasm'))files.set(name+'/'+file,await readFile(new URL(file,url)))
  }
  return files
 }
 return {name:'screen-track-local-recorder-assets',
  async configureServer(server){
   const data=await assets()
   server.middlewares.use((req,res,next)=>{
    const path=req.url?.split('?')[0]??''
    if(!path.startsWith(prefix))return next()
    const body=data.get(path.slice(prefix.length))
    if(!body){res.statusCode=404;res.end();return}
    res.setHeader('Content-Type',path.endsWith('.wasm')?'application/wasm':'text/javascript')
    res.setHeader('Content-Length',body.length);res.setHeader('Cache-Control','no-cache')
    res.end(req.method==='HEAD'?undefined:body)
   })
  },
  async generateBundle(){for(const [path,source] of await assets())this.emitFile({type:'asset',fileName:'recorder-assets/'+path,source})}
 }
}
