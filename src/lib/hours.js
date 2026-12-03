// Opening hours, holiday caveats, hand-verified checks, seasonal events, and indoor/outdoor.
import { HOLIDAYS, WEEKDAYS, SLOT, dow, addDays, mm, toMin, nyDate, fmtMin, fmtTime, shortDate } from "./time.js";
import { TRIP_END } from "../config.js";

// Rough windows for parts of day / meals (minutes after midnight), used to check against hours.
export const WIN={ breakfast:[420,630], brunch:[600,840], lunch:[690,870], snack:[840,1020], dinner:[1050,1290], dessert:[1140,1380],
                   morning:[480,720], afternoon:[720,1020], evening:[1020,1260], night:[1260,1440] };

function ymd(o){ return o && o.year ? o.year+"-"+String(o.month).padStart(2,"0")+"-"+String(o.day).padStart(2,"0") : null; }

export function fmtIv(iv){
  if(!iv.length) return "";
  if(iv.length===1 && iv[0][0]===0 && iv[0][1]>=1440) return "Open 24 hours";
  return "Open "+iv.slice().sort((a,b)=>a[0]-b[0]).map(([a,b])=>fmtMin(a)+"–"+fmtMin(b)).join(", ");
}

// Open intervals on a given date. Date-specific hours (which include holidays) win when we have them.
export function intervalsFor(place, day){
  if(!place) return null;
  if(Array.isArray(place.hours_current) && place.hours_checked_at){
    const from=nyDate(place.hours_checked_at);
    if(day>=from && day<=addDays(from,6)){
      const out=[];
      for(const p of place.hours_current){
        if(!p.open) continue;
        if(!p.close) return { iv:[[0,1440]], exact:true };
        const od=ymd(p.open.date), cd=ymd(p.close.date), os=mm(p.open.hour,p.open.minute), cs=mm(p.close.hour,p.close.minute);
        if(od===day) out.push([os, cd===day ? cs : 1440]);
        else if(cd===day) out.push([0, cs]);
      }
      return { iv:out, exact:true };
    }
  }
  if(!Array.isArray(place.hours) || !place.hours.length) return null;
  const d=dow(day), out=[];
  for(const p of place.hours){
    if(!p.open) continue;
    if(!p.close) return { iv:[[0,1440]], exact:false };
    const od=p.open.day, cd=p.close.day, os=mm(p.open.hour,p.open.minute), cs=mm(p.close.hour,p.close.minute);
    const same = od===cd && cs>os;
    if(od===d) out.push([os, same ? cs : 1440]);
    else if(!same && cd===d) out.push([0, cs]);
  }
  return { iv:out, exact:false };
}

export function regularText(place, day){
  const t=Array.isArray(place.hours_text) ? place.hours_text[(dow(day)+6)%7] : "";   // Google lists Monday first
  if(!t) return "";
  const body=t.replace(/^[^:]+:\s*/,"");
  if(/24 hours/i.test(body)) return "Open 24 hours";
  if(/closed/i.test(body)) return "";
  return "Open "+body.replace(/\s*–\s*/g,"–").replace(/:00/g,"");
}

// A check someone made by hand: { status:'open'|'closed', note, checked_by, checked_at, open_from, open_to }
export function checkLabel(ck){
  if(!ck) return "";
  const who = ck.checked_by ? " by "+ck.checked_by : "";
  if(ck.status==="closed") return "Verified closed"+who+(ck.note?" · "+ck.note:"");
  const hrs = ck.open_from ? " "+fmtTime(ck.open_from)+(ck.open_to?"–"+fmtTime(ck.open_to):"") : "";
  return "Verified open"+hrs+who+(ck.note?" · "+ck.note:"");
}

// it: schedule item; place: its place row; check: a hand-verified check for (place, day) or null.
export function hoursCheck(it, place, check){
  const hol=HOLIDAYS[it.day];
  if(check){
    // Someone confirmed it: trust them over Google.
    let warn="";
    if(check.status==="closed") warn="Closed that day (verified)";
    else if(it.start_time && check.open_from){
      const s=toMin(it.start_time), a=toMin(check.open_from), b=check.open_to?toMin(check.open_to):1440;
      if(s<a || s>=b) warn="Closed at "+fmtTime(it.start_time)+" (verified hours)";
    }
    return { label:checkLabel(check), warn, soft:"", verified:true };
  }
  const r=intervalsFor(place, it.day); if(!r) return hol ? { label:"", warn:"", soft:hol+": hours unknown. Confirm with the place and mark it verified.", verified:false } : null;
  let label = r.exact ? fmtIv(r.iv) : (regularText(place,it.day) || fmtIv(r.iv));
  if(/Open Closed/i.test(label)) label="";
  let warn="";
  if(!r.iv.length) warn = r.exact ? "Closed "+(hol?"on "+hol:"that day") : "Usually closed on "+WEEKDAYS[dow(it.day)]+"s";
  else if(it.start_time){
    const s=toMin(it.start_time), e=it.end_time?toMin(it.end_time):null;
    if(!r.iv.some(([a,b])=>s>=a && s<b)) warn="Closed at "+fmtTime(it.start_time);
    else if(e && !r.iv.some(([a,b])=>s>=a && e<=b)) warn="Closes before "+fmtTime(it.end_time);
  }else if(it.slot && WIN[it.slot]){
    const [a,b]=WIN[it.slot];
    if(!r.iv.some(([x,y])=>x<b && y>a)) warn="Closed around "+SLOT[it.slot].label.toLowerCase();
  }
  const soft = (!r.exact && hol) ? hol+": holiday hours may differ. Confirm with the place and mark it verified." : "";
  return { label, warn, soft, verified:false };
}

export function eventCheck(it, place, eventsById){
  const ev = place && place.event_id ? eventsById.get(place.event_id) : null;
  if(!ev) return null;
  if(ev.pack && ev.pack!=="holiday" && !ev.starts) return null;   // a pack suggestion with no dates isn't an event
  const usual = ev.confirmed ? "" : " (usual dates)";
  const range = ev.starts===ev.ends ? shortDate(ev.starts)+" only" : shortDate(ev.starts)+" – "+shortDate(ev.ends);
  if(it.day<ev.starts || it.day>ev.ends) return { warn: ev.name+" isn't running that day: "+range+usual };
  if(Array.isArray(ev.weekdays) && ev.weekdays.length && !ev.weekdays.includes(dow(it.day))){
    const WD=["Sundays","Mondays","Tuesdays","Wednesdays","Thursdays","Fridays","Saturdays"];
    return { warn: ev.name+" only runs on "+ev.weekdays.map(d=>WD[d]).join(" & ") };
  }
  if(ev.ends<TRIP_END && ev.starts!==ev.ends) return { info: "Seasonal: runs through "+shortDate(ev.ends)+usual };
  return { info: "Seasonal: "+(ev.starts===ev.ends ? range : "runs "+range)+usual };
}

export const OUTDOOR_RX=/park|garden|plaza|market|zoo|beach|square|pier|bridge|rink|street|village|cemetery|promenade|ferry|lights/i;
// 'outdoor' | 'indoor' | 'mixed' — a tag someone set wins; otherwise a guess from the place type.
export function settingOf(place, eventsById){
  if(!place) return "indoor";
  if(place.setting==="indoor" || place.setting==="outdoor" || place.setting==="mixed") return place.setting;
  const ev = place.event_id && eventsById ? eventsById.get(place.event_id) : null;
  if(ev && typeof ev.outdoor==="boolean") return ev.outdoor ? "outdoor" : "indoor";
  return (place.category==="location" || OUTDOOR_RX.test(place.type||"")) ? "outdoor" : "indoor";
}
export function isOutdoor(it, place, eventsById){ return settingOf(place, eventsById)==="outdoor"; }
