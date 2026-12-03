// Ordering, conflict checks and day summaries for the itinerary. Pure functions, no DOM.
import { eff, toMin, fmtUSD, HOLIDAYS } from "./time.js";
import { hoursCheck, eventCheck, settingOf } from "./hours.js";
import { normCat } from "../config.js";

export function sortDay(list){
  return [...list].sort((a,b)=>(a.position-b.position) || (eff(a)<eff(b)?-1:eff(a)>eff(b)?1:0) || (a.created_at<b.created_at?-1:1));
}
// Where a new/edited item goes: among timed items by time, otherwise at the end of the day.
export function chronoPosition(dayList, start){
  const list=sortDay(dayList);
  if(!list.length) return 1;
  if(start){
    const s=start.length===5 ? start+":00" : start;
    const idx=list.findIndex(i=>eff(i) && eff(i)>s);
    if(idx===0) return list[0].position-1;
    if(idx>0) return (list[idx-1].position+list[idx].position)/2;
  }
  return list[list.length-1].position+1;
}
// Timed items that overlap: Map(id -> other item's name)
export function overlapsIn(list){
  const timed=list.filter(i=>i.start_time), overlaps=new Map();
  for(let a=0;a<timed.length;a++) for(let b=a+1;b<timed.length;b++){
    const A=timed[a], B=timed[b];
    const aEnd=A.end_time||A.start_time, bEnd=B.end_time||B.start_time;
    const clash = A.start_time===B.start_time || (A.start_time<bEnd && B.start_time<aEnd);
    if(clash){ overlaps.set(A.id,B.name); overlaps.set(B.id,A.name); }
  }
  return overlaps;
}
// Timed items that sit earlier than something above them (the list is in display order).
export function outOfOrder(list){
  const ooo=new Set(); let maxT="";
  for(const it of list){ const t=eff(it); if(!t) continue; if(t<maxT) ooo.add(it.id); else maxT=t; }
  return ooo;
}

// Per-person and whole-group cost for one item (null when it can't be worked out without a group size).
export function itemCost(it, party){
  if(it.cost==null || it.cost==="") return null;
  const c=Number(it.cost);
  return it.cost_per==="group" ? { pp: party ? c/party : null, group:c } : { pp:c, group: party ? c*party : null };
}
export function costText(it, party){
  const c=Number(it.cost);
  if(it.cost_per==="group") return fmtUSD(c)+" total"+(party ? " (≈"+fmtUSD(c/party)+" each)" : "");
  return fmtUSD(c)+" per person"+(party && party>1 ? " ("+fmtUSD(c*party)+" for "+party+")" : "");
}

// Thresholds for an overpacked day. Hard starts = exact start times (tickets, reservations) you can't slide.
export const PACKED = { items:7, hardStarts:3, walkMi:4, hours:12 };
export function packedReasons(sm, trip){
  const r=[];
  if(sm.hardStarts>=PACKED.hardStarts) r.push(sm.hardStarts+" fixed start times");
  if(trip && trip.walkMi>=PACKED.walkMi) r.push("~"+Math.round(trip.walkMi*10)/10+" mi on foot");
  if(sm.n>=PACKED.items) r.push(sm.n+" stops");
  if(sm.spanHours>=PACKED.hours) r.push(Math.round(sm.spanHours)+"-hour day");
  return r;
}

// ctx: { placeById, party, eventsById, checkFor(placeId, day) }
export function daySummary(list, ctx){
  const { placeById, party, eventsById, checkFor } = ctx;
  const counts={}; let lunch=false, dinner=false, hoursIssues=0, eventIssues=0, outdoor=0, indoor=0, pp=0, ppPartial=false, group=0, groupPartial=false, costN=0, toBook=0, hardStarts=0, unverifiedHoliday=0;
  let first=null, last=null;
  for(const it of list){
    const c=normCat(it.category);
    counts[c]=(counts[c]||0)+1;
    const place=placeById.get(it.place_id);
    if(it.category==="restaurant"){
      const t=it.start_time?toMin(it.start_time):null;
      if(["lunch","brunch"].includes(it.slot) || (t!=null && t>=660 && t<900)) lunch=true;
      if(it.slot==="dinner" || (t!=null && t>=1020 && t<1350)) dinner=true;
    }
    const ck = checkFor ? checkFor(it.place_id, it.day) : null;
    const hc=hoursCheck(it, place, ck); if(hc && hc.warn) hoursIssues++;
    if(HOLIDAYS[it.day] && it.place_id && !ck) unverifiedHoliday++;
    const ec=eventCheck(it, place, eventsById); if(ec && ec.warn) eventIssues++;
    const s=settingOf(place, eventsById); if(s==="outdoor") outdoor++; else if(s==="indoor" && place) indoor++;
    if(it.booking_status==="needed") toBook++;
    if(it.start_time){ hardStarts++; const m=toMin(it.start_time); if(first==null||m<first) first=m; const e=it.end_time?toMin(it.end_time):m+60; if(last==null||e>last) last=e; }
    const ic=itemCost(it, party);
    if(ic){ costN++; if(ic.pp==null) ppPartial=true; else pp+=ic.pp; if(ic.group==null) groupPartial=true; else group+=ic.group; }
  }
  const spanHours = first!=null ? (last-first)/60 : 0;
  return { n:list.length, counts, lunch, dinner, hoursIssues, eventIssues, outdoor, indoor, pp, ppPartial, group, groupPartial, costN, toBook, hardStarts, spanHours, unverifiedHoliday };
}

// Rain plan: for a wet day with outdoor stops, find the best dry day to swap whole days with.
// days: [{ day, sum, wx, list }] ; returns { day, with, reason } or null.
export function rainSwap(target, days){
  if(!target.wx || target.wx.kind!=="forecast" || !target.wx.wet || !target.sum.outdoor) return null;
  const booked = l => l.filter(i=>i.booking_status==="booked" || i.start_time).length;
  const cands = days.filter(d=>d.day!==target.day && d.wx && d.wx.kind==="forecast" && !d.wx.wet)
    .map(d=>({ d, score: (d.sum.outdoor===0 ? 2 : 0) + (d.sum.n===0 ? 1 : 0) + (booked(d.list)===0 ? 2 : 0) + (d.sum.indoor>0 ? 1 : 0) - Math.abs(dayIndex(d.day)-dayIndex(target.day))*0.05 }))
    .sort((a,b)=>b.score-a.score);
  if(!cands.length) return null;
  const best=cands[0].d;
  const locks = booked(target.list)+booked(best.list);
  return { day:target.day, with:best.day, outdoor:target.sum.outdoor, dryPop: best.wx.pop, locks };
}
function dayIndex(d){ return Math.round(new Date(d+"T12:00:00Z").getTime()/86400e3); }
