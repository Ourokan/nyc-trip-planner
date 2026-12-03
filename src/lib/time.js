// Dates and times. Days are "YYYY-MM-DD" strings in New York; times are "HH:MM" or "HH:MM:SS".
import { TRIP_START, TRIP_END } from "../config.js";

// Parts of day / meals, with a rough time used only for ordering.
export const MEALS = [["breakfast","Breakfast","08:00:00"],["brunch","Brunch","11:00:00"],["lunch","Lunch","12:30:00"],
                      ["snack","Snack","15:30:00"],["dinner","Dinner","19:00:00"],["dessert","Dessert","21:00:00"]];
export const PARTS = [["morning","Morning","09:00:00"],["afternoon","Afternoon","14:00:00"],["evening","Evening","19:30:00"],["night","Night","22:00:00"]];
export const SLOT = Object.fromEntries([...MEALS,...PARTS].map(([v,l,t])=>[v,{label:l,time:t}]));

export const HOLIDAYS = { "2026-12-24":"Christmas Eve", "2026-12-25":"Christmas Day", "2026-12-31":"New Year's Eve", "2027-01-01":"New Year's Day" };
export const WEEKDAYS = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];

// Time used for ordering: exact start, else the slot's rough time, else none.
export function eff(x){ return x.start_time || (x.slot && SLOT[x.slot] ? SLOT[x.slot].time : ""); }
export function whenText(x){
  if(x.start_time) return fmtTime(x.start_time)+(x.end_time?" – "+fmtTime(x.end_time):"");
  if(x.slot && SLOT[x.slot]) return SLOT[x.slot].label;
  return "Anytime";
}
export function tripDays(start=TRIP_START, end=TRIP_END){
  const out=[]; const d=new Date(start+"T12:00:00Z"), e=new Date(end+"T12:00:00Z");
  for(; d<=e; d.setUTCDate(d.getUTCDate()+1)) out.push(d.toISOString().slice(0,10));
  return out;
}
export function todayNY(){ return new Intl.DateTimeFormat("en-CA",{timeZone:"America/New_York"}).format(new Date()); }
export function nyDate(ts){ return new Intl.DateTimeFormat("en-CA",{timeZone:"America/New_York"}).format(new Date(ts)); }
export function hhmm(t){ return t ? t.slice(0,5) : ""; }
export function fmtTime(t){
  if(!t) return "";
  let [h,m]=t.split(":").map(Number); const ap=h>=12?"PM":"AM"; h=h%12||12;
  return h+(m?":"+String(m).padStart(2,"0"):"")+" "+ap;
}
export function fmtDay(d){
  const [y,mo,da]=d.split("-").map(Number);
  return new Date(Date.UTC(y,mo-1,da)).toLocaleDateString(undefined,{weekday:"long",month:"short",day:"numeric",timeZone:"UTC"});
}
export function shortDate(d){ const [y,m,dd]=d.split("-").map(Number); return new Date(Date.UTC(y,m-1,dd)).toLocaleDateString(undefined,{month:"short",day:"numeric",timeZone:"UTC"}); }
export function dow(d){ return new Date(d+"T12:00:00Z").getUTCDay(); }
export function addDays(d,n){ const x=new Date(d+"T12:00:00Z"); x.setUTCDate(x.getUTCDate()+n); return x.toISOString().slice(0,10); }
export function toMin(t){ const [h,mi]=t.split(":").map(Number); return h*60+mi; }
export function mm(h,mi){ return (h||0)*60+(mi||0); }
export function fmtMin(x){
  if(x>=1440) return "midnight";
  const h=Math.floor(x/60), mi=x%60, ap=h>=12?"PM":"AM", hh=h%12||12;
  if(x===720) return "noon";
  return hh+(mi?":"+String(mi).padStart(2,"0"):"")+" "+ap;
}
export function fmtDur(m){ m=Math.round(m); return m<60 ? m+" min" : Math.floor(m/60)+"h"+(m%60?" "+(m%60)+"m":""); }
export function fmtUSD(n){ return new Intl.NumberFormat("en-US",{ style:"currency", currency:"USD", maximumFractionDigits: Math.round(n*100)%100 ? 2 : 0 }).format(n); }
export function ago(ts){
  const s=Math.max(0,(Date.now()-new Date(ts).getTime())/1000);
  if(s<45) return "just now";
  const m=Math.round(s/60); if(m<60) return m+" min ago";
  const h=Math.round(m/60); if(h<24) return h+(h===1?" hr ago":" hrs ago");
  const d=Math.round(h/24); if(d<7) return d+(d===1?" day ago":" days ago");
  return new Date(ts).toLocaleDateString(undefined,{month:"short",day:"numeric"});
}
