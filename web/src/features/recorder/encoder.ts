import type { FFmpeg } from '@ffmpeg/ffmpeg'
import type { Bytes, Kind } from './crypto.ts'
import { LIMITS } from './types.ts'
export class LocalEncoder {
 private ffmpeg:FFmpeg|null=null
 private tail:Promise<unknown>=Promise.resolve()
 private run<T>(operation:()=>Promise<T>):Promise<T>{const result=this.tail.catch(()=>{}).then(operation);this.tail=result;return result}
 private async instance(){
  if(this.ffmpeg)return this.ffmpeg
  const {FFmpeg}=await import('@ffmpeg/ffmpeg'),ffmpeg=new FFmpeg();this.ffmpeg=ffmpeg
  try{await this.timeout(ffmpeg.load({classWorkerURL:new URL('/recorder-assets/ffmpeg/worker.js',location.origin).href,coreURL:new URL('/recorder-assets/core/ffmpeg-core.js',location.origin).href,wasmURL:new URL('/recorder-assets/core/ffmpeg-core.wasm',location.origin).href}))}catch(error){if(this.ffmpeg===ffmpeg)this.close();throw error}
  return ffmpeg
 }
 private async timeout<T>(promise:Promise<T>):Promise<T>{
  let timer:ReturnType<typeof setTimeout>|undefined
  try{return await Promise.race([promise,new Promise<never>((_,reject)=>{timer=setTimeout(()=>{this.close();reject(Error('The local encoder timed out. Encrypted inputs remain available for retry.'))},120000)})])}finally{clearTimeout(timer)}
 }
 async ready(){await this.run(()=>this.instance())}
 async batch(kind:Kind,frames:Bytes[],width:number,height:number):Promise<Bytes>{
  if(!frames.length||frames.length>LIMITS.batch||frames.some(b=>b.length>LIMITS.sampleBytes)||frames.reduce((n,b)=>n+b.length,0)>LIMITS.batchBytes)throw Error('The encoder batch exceeds its input limit.')
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<2||height<2||width>1920||height>1920)throw Error('Unsupported source dimensions.')
  return this.run(async()=>{
   const ffmpeg=await this.instance(),names:string[]=[]
   try{
    for(let i=0;i<frames.length;i++){const name='frame'+String(i).padStart(3,'0')+'.jpg';names.push(name);await ffmpeg.writeFile(name,frames[i].slice())}
    names.push('part.mp4')
    const args=['-framerate',kind==='fast'?'30':'2','-i','frame%03d.jpg','-vf','scale='+width+':'+height+',format=yuv420p'+(kind==='screenshots'?',tpad=stop_mode=clone:stop=1,fps=30':''),'-frames:v',String(frames.length*(kind==='fast'?1:15)),'-c:v','libx264','-preset','ultrafast','-crf','23','-r','30','-an','-video_track_timescale','15360','-movflags','+faststart','-fs',String(LIMITS.maxOutput+1048576),'part.mp4']
    if(await this.timeout(ffmpeg.exec(args,110000))!==0)throw Error('FFmpeg could not encode these samples. Retry the retained encrypted inputs.')
    const out=await ffmpeg.readFile('part.mp4');if(typeof out==='string'||!out.length||out.length>LIMITS.maxOutput)throw Error('The encoder output exceeds the supported limit.')
    return new Uint8Array(out)
   }catch(error){this.close();throw error}finally{if(ffmpeg.loaded)for(const name of names)await ffmpeg.deleteFile(name).catch(()=>{})}
  })
 }
 async concat(parts:Bytes[]):Promise<Bytes>{
  const total=parts.reduce((n,b)=>n+b.length,0)
  if(!parts.length||parts.length>2000||total>LIMITS.maxOutput)throw Error('Final output exceeds the 128 MiB encoding limit.')
  return this.run(async()=>{
   const ffmpeg=await this.instance(),names:string[]=[]
   try{
    for(let i=0;i<parts.length;i++){const name='part'+i+'.mp4';names.push(name);await ffmpeg.writeFile(name,parts[i].slice())}
    names.push('parts.txt','final.mp4')
    await ffmpeg.writeFile('parts.txt',parts.map((_,i)=>"file 'part"+i+".mp4'").join('\n'))
    if(await this.timeout(ffmpeg.exec(['-f','concat','-safe','1','-i','parts.txt','-vf','setpts=N/(30*TB)','-vsync','0','-c:v','libx264','-preset','ultrafast','-crf','23','-r','30','-an','-video_track_timescale','15360','-movflags','+faststart','-fs',String(LIMITS.maxOutput+1048576),'final.mp4'],110000))!==0)throw Error('FFmpeg could not assemble the final recording.')
    const out=await ffmpeg.readFile('final.mp4')
    if(typeof out==='string'||!out.length||out.length>LIMITS.maxOutput)throw Error('Final video exceeds the 128 MiB output limit.')
    return new Uint8Array(out)
   }catch(error){this.close();throw error}finally{if(ffmpeg.loaded)for(const name of names)await ffmpeg.deleteFile(name).catch(()=>{})}
  })
 }
 close(){this.ffmpeg?.terminate();this.ffmpeg=null}
}
