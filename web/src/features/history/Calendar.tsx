import {useRef} from 'react'
import {calendarDays,changeMonth,moveDay,dayInZone} from './model'
import {ErrorNotice} from '../../components/Feedback'
import type {ApiError} from '../../lib/api'
export function Calendar({month,selected,counts,timeZone,loading,error,onMonth,onDate,onRetry}:{month:string;selected:string|null;counts:Record<string,number>;timeZone:string;loading:boolean;error:ApiError|null;onMonth:(month:string)=>void;onDate:(date:string|null)=>void;onRetry:()=>void}){
 const grid=useRef<HTMLDivElement>(null),focus=useRef<string|null>(null)
 const days=calendarDays(month),today=dayInZone(new Date().toISOString(),timeZone)
 const heading=new Intl.DateTimeFormat(undefined,{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(month+'-01T12:00:00Z'))
 const focusDay=(day:string)=>{focus.current=day;if(day.slice(0,7)!==month)onMonth(day.slice(0,7));else grid.current?.querySelector<HTMLButtonElement>('[data-day="'+day+'"]')?.focus()}
 return <section className="calendar" aria-label="Recording calendar">
  <div className="calendar-heading"><h2>{heading}</h2><div className="actions"><button className="text-button" type="button" aria-label="Previous month" disabled={month==='0001-01'} onClick={()=>onMonth(changeMonth(month,-1))}>‹</button><button className="text-button" type="button" aria-label="Next month" disabled={month==='9999-12'} onClick={()=>onMonth(changeMonth(month,1))}>›</button></div></div>
  <div className="calendar-grid" role="group" aria-label={heading} ref={grid}>
   {['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(d=><span className="calendar-weekday" key={d} aria-hidden="true">{d.slice(0,1)}</span>)}
   {days.map((day,i)=>day?<button type="button" className="calendar-day" key={day} data-day={day} aria-pressed={day===selected} aria-current={day===today?'date':undefined} aria-label={day+(loading?' · counts loading':error?' · counts unavailable':' · '+(counts[day]??0)+' recordings')} tabIndex={day===(selected??(today.startsWith(month)?today:month+'-01'))?0:-1} ref={node=>{if(node&&focus.current===day){node.focus();focus.current=null}}} onClick={()=>onDate(selected===day?null:day)} onKeyDown={e=>{
    const moves:Record<string,number>={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7}
    if(e.key in moves){e.preventDefault();const next=moveDay(day,moves[e.key]);if(next.length===10&&!next.startsWith('0000'))focusDay(next)}
    else if(e.key==='Home'||e.key==='End'){e.preventDefault();focusDay(month+(e.key==='Home'?'-01':'-'+String(days.filter(Boolean).length)))}
    else if(e.key==='PageUp'||e.key==='PageDown'){e.preventDefault();if(month==='0001-01'&&e.key==='PageUp'||month==='9999-12'&&e.key==='PageDown')return;const m=changeMonth(month,e.key==='PageUp'?-1:1);focusDay(m+'-01')}
   }}><span>{Number(day.slice(8))}</span><span className="calendar-count" aria-hidden="true">{loading||error?'–':counts[day]??0}</span></button>:<span key={'empty'+i}/>)}
  </div>
  <div className="calendar-footer"><button className="text-button" type="button" onClick={()=>{if(today.slice(0,7)!==month)onMonth(today.slice(0,7));onDate(today)}}>Today</button>{selected&&<button className="text-button" type="button" onClick={()=>onDate(null)}>Clear date</button>}</div>
  <p className="small muted">Completed sessions · {timeZone}</p>
  {error&&<ErrorNotice error={error} onRetry={onRetry} />}
 </section>
}
