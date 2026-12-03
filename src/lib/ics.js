// Calendar export (.ics and Google Calendar links).
import { SLOT, hhmm, toMin, addDays } from "./time.js";
import { costText } from "./schedule.js";

// Parts of day / meals become sensible blocks; "Anytime" becomes an all-day event.
export const CAL_SLOT={ breakfast:["08:00","09:00"], brunch:["11:00","12:30"], lunch:["12:30","13:30"], snack:["15:30","16:00"],
  dinner:["19:00","20:30"], dessert:["21:00","21:45"], morning:["09:00","12:00"], afternoon:["13:00","17:00"], evening:["18:00","21:00"], night:["21:00","23:00"] };
export function calTimes(it){
  if(it.start_time){
    const s=hhmm(it.start_time);
    let e=it.end_time ? hhmm(it.end_time) : null;
    if(!e){ const m=Math.min(toMin(s)+90, 1439); e=String(Math.floor(m/60)).padStart(2,"0")+":"+String(m%60).padStart(2,"0"); }
    return { s, e };
  }
  if(it.slot && CAL_SLOT[it.slot]) return { s:CAL_SLOT[it.slot][0], e:CAL_SLOT[it.slot][1] };
  return null;
}
export function calTitle(it){ return it.name+(it.slot && !it.start_time && SLOT[it.slot] ? " ("+SLOT[it.slot].label+")" : ""); }
export function calDetails(it, party, homeUrl){
  const lines=[];
  if(it.slot && !it.start_time && SLOT[it.slot]) lines.push(SLOT[it.slot].label+" (time is approximate)");
  if(it.note) lines.push(it.note);
  if(it.booking_status==="booked") lines.push("Booked"+(it.confirmation?" · confirmation "+it.confirmation:""));
  else if(it.booking_status==="needed") lines.push("Still needs booking");
  if(it.booking_url) lines.push("Reservation: "+it.booking_url);
  if(it.cost!=null) lines.push("Cost: "+costText(it, party));
  if(it.maps_url) lines.push("Map: "+it.maps_url);
  if(homeUrl) lines.push("Trip planner: "+homeUrl);
  return lines.join("\n");
}
export const ymdC=d=>d.replace(/-/g,"");
export function icsEsc(s){ return String(s==null?"":s).replace(/\\/g,"\\\\").replace(/;/g,"\\;").replace(/,/g,"\\,").replace(/\r?\n/g,"\\n"); }
export function icsFold(line){ const enc=new TextEncoder(); const out=[]; let cur=""; for(const ch of line){ if(enc.encode(cur+ch).length>74){ out.push(cur); cur=" "+ch; } else cur+=ch; } out.push(cur); return out.join("\r\n"); }
export function buildICS(list, title, party, homeUrl){
  const stamp=new Date().toISOString().replace(/[-:]/g,"").replace(/\.\d+/,"");
  const L=["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//NYC Trip Planner//EN","CALSCALE:GREGORIAN","METHOD:PUBLISH",
    "X-WR-CALNAME:"+icsEsc(title),"X-WR-TIMEZONE:America/New_York",
    "BEGIN:VTIMEZONE","TZID:America/New_York",
    "BEGIN:DAYLIGHT","TZOFFSETFROM:-0500","TZOFFSETTO:-0400","TZNAME:EDT","DTSTART:19700308T020000","RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU","END:DAYLIGHT",
    "BEGIN:STANDARD","TZOFFSETFROM:-0400","TZOFFSETTO:-0500","TZNAME:EST","DTSTART:19701101T020000","RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU","END:STANDARD",
    "END:VTIMEZONE"];
  for(const it of list){
    const t=calTimes(it);
    L.push("BEGIN:VEVENT","UID:"+it.id+"@nyc-trip-planner","DTSTAMP:"+stamp);
    if(t) L.push("DTSTART;TZID=America/New_York:"+ymdC(it.day)+"T"+t.s.replace(":","")+"00", "DTEND;TZID=America/New_York:"+ymdC(it.day)+"T"+t.e.replace(":","")+"00");
    else L.push("DTSTART;VALUE=DATE:"+ymdC(it.day), "DTEND;VALUE=DATE:"+ymdC(addDays(it.day,1)), "TRANSP:TRANSPARENT");
    L.push("SUMMARY:"+icsEsc(calTitle(it)));
    if(it.address) L.push("LOCATION:"+icsEsc([it.name,it.address].filter(Boolean).join(", ")));
    L.push("DESCRIPTION:"+icsEsc(calDetails(it, party, homeUrl)));
    if(it.maps_url) L.push("URL:"+it.maps_url);
    L.push("END:VEVENT");
  }
  L.push("END:VCALENDAR");
  return L.map(icsFold).join("\r\n")+"\r\n";
}
export function googleCalUrl(it, party, homeUrl){
  const t=calTimes(it);
  const dates = t ? ymdC(it.day)+"T"+t.s.replace(":","")+"00/"+ymdC(it.day)+"T"+t.e.replace(":","")+"00" : ymdC(it.day)+"/"+ymdC(addDays(it.day,1));
  const q=new URLSearchParams({ action:"TEMPLATE", text:calTitle(it), dates, ctz:"America/New_York",
    location:[it.name,it.address].filter(Boolean).join(", "), details:calDetails(it, party, homeUrl) });
  return "https://calendar.google.com/calendar/render?"+q.toString();
}
