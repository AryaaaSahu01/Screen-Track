// ActiveClock still owns pause/stop accounting; this adapter excludes wake discontinuities.
export function activityTime(read:()=>number=()=>performance.now()):()=>number {
 let last=read(),active=0
 return ()=>{const now=read(),delta=now-last;if(!Number.isFinite(delta)||delta<0)throw Error('The capture time source moved backwards.');last=now;if(delta<=5000)active+=delta;return active}
}
