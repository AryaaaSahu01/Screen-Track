import http from 'node:http'
import {createReadStream} from 'node:fs'
import {realpath,stat} from 'node:fs/promises'
import {resolve,extname,sep} from 'node:path'

export async function startApplication({root,port,api}){
 const base=await realpath(root)
 const server=http.createServer(async(req,res)=>{
  try{
   const path=new URL(req.url,'http://127.0.0.1').pathname
   if(path.startsWith('/api/')||path.startsWith('/__fixture/')){
    if(!api){res.writeHead(503,{'Content-Type':'application/json'});res.end('{"code":"unavailable","message":"Test API bridge not configured"}');return}
    const upstream=http.request(new URL(req.url,api),{method:req.method,headers:req.headers,timeout:90000},response=>{res.writeHead(response.statusCode,response.headers);response.pipe(res)})
    upstream.on('timeout',()=>upstream.destroy())
    upstream.on('error',()=>{if(!res.headersSent)res.writeHead(503,{'Content-Type':'application/json'});res.end('{"code":"unavailable","message":"Test API bridge unavailable"}')})
    res.on('close',()=>upstream.destroy());req.pipe(upstream);return
   }
   if(!['GET','HEAD'].includes(req.method)){res.writeHead(405,{Allow:'GET, HEAD'});res.end();return}
   let file=resolve(base,'.'+decodeURIComponent(path))
   if(file!==base&&!file.startsWith(base+sep)){res.writeHead(404);res.end();return}
   try{if((await stat(file)).isDirectory())file=resolve(file,'index.html')}
   catch{if(extname(file)){res.writeHead(404);res.end();return}file=resolve(base,'index.html')}
   file=await realpath(file)
   if(!file.startsWith(base+sep)){res.writeHead(404);res.end();return}
   const info=await stat(file)
   res.writeHead(200,{'Content-Type':({'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.wasm':'application/wasm','.txt':'text/plain'})[extname(file)]||'application/octet-stream','Content-Length':info.size,'Cache-Control':'no-store'})
   if(req.method==='HEAD'){res.end();return}
   const body=createReadStream(file);body.on('error',()=>res.destroy());res.on('close',()=>body.destroy());body.pipe(res)
  }catch{if(!res.headersSent)res.writeHead(404);res.end()}
 })
 server.requestTimeout=90000;server.headersTimeout=10000
 await new Promise((yes,no)=>{server.once('error',no);server.listen(port,'127.0.0.1',yes)})
 return {origin:'http://127.0.0.1:'+server.address().port,async close(){server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}}
}
