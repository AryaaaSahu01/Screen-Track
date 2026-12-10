import assert from 'node:assert/strict'

// Metadata loading is not a playback proof. Exercise decoded media through ended.
export async function verifyPlayback(video){
 const result=await video.evaluate(async element=>{
  element.muted=true;element.currentTime=0
  let finish,fail
  const ended=new Promise((resolve,reject)=>{finish=resolve;fail=reject})
  const onEnd=()=>finish(),onError=()=>fail(Error('Client-decrypted video could not decode'))
  element.addEventListener('ended',onEnd,{once:true});element.addEventListener('error',onError,{once:true})
  let timer
  try{
   await Promise.race([Promise.all([element.play(),ended]),new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(Error('Client playback did not finish within ten seconds')),10000)})])
   return {ended:element.ended,currentTime:element.currentTime,decodedFrames:element.getVideoPlaybackQuality().totalVideoFrames}
  }finally{clearTimeout(timer);element.pause();element.removeEventListener('ended',onEnd);element.removeEventListener('error',onError)}
 })
 assert.equal(result.ended,true);assert.ok(result.currentTime>0);assert.ok(result.decodedFrames>0)
 return result
}
