// Turn OCR text from a receipt photo into { merchant, date, subtotal, tax, tip, total, items[] } (cents, or null).
// Heuristics only: whatever it finds gets shown in a form for someone to check.

const MONEY = /(?:\$\s*)?(-?\d{1,5}(?:[.,]\d{2}))\b/g;
function lastMoney(line){
  const m=[...line.matchAll(MONEY)]; if(!m.length) return null;
  const v=m[m.length-1][1].replace(",",".");
  const n=Number(v); return isFinite(n) ? Math.round(n*100) : null;
}
function clean(s){ return s.replace(/[|_]/g," ").replace(/\s+/g," ").trim(); }

const KEYS = [
  ["total", /\b(?:grand\s+)?total\b(?!\s*(?:tax|savings|discount|items?|qty|quantity))|amount\s+due|balance\s+due|\bdue\b|you\s+pay|charge[d]?\b/i],
  ["subtotal", /sub\s*-?\s*total|\bsubtot/i],
  ["tax", /\btax(?:es)?\b|\bhst\b|\bgst\b|sales\s+tax/i],
  ["tip", /\btip\b|gratuity|service\s+charge|\bserv\b/i],
];
const SKIP = /change|cash|visa|master|amex|card|auth|approval|ref\b|account|acct|terminal|batch|tel|phone|fax|order\s*#|table|guest|server|thank|www\.|\.com|receipt|invoice|copy|merchant/i;

export function parseDate(text){
  // 12/24/2026, 12-24-26, 2026-12-24, Dec 24 2026, 24 Dec 2026
  const now=new Date();
  const MON="jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec";
  const m3=text.match(new RegExp("\\b("+MON+")[a-z]*\\.?\\s+(\\d{1,2})(?!\\d)(?:st|nd|rd|th)?,?\\s*(\\d{4})?","i"));
  if(m3) return iso(m3[3]?+m3[3]:now.getFullYear(), monthNum(m3[1]), +m3[2]);
  const m4=text.match(new RegExp("\\b(\\d{1,2})\\s+("+MON+")[a-z]*\\.?,?\\s*(\\d{4})?","i"));
  if(m4) return iso(m4[3]?+m4[3]:now.getFullYear(), monthNum(m4[2]), +m4[1]);
  const m1=text.match(/\b(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})\b/);
  if(m1) return iso(+m1[1], +m1[2], +m1[3]);
  const m2=text.match(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})\b/);
  if(m2){ let y=+m2[3]; if(y<100) y+=2000; return iso(y, +m2[1], +m2[2]); }
  return null;
}
function monthNum(s){ return ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"].indexOf(s.slice(0,3).toLowerCase())+1; }
function iso(y,m,d){
  if(!(y>=2000 && y<=2100 && m>=1 && m<=12 && d>=1 && d<=31)) return null;
  return y+"-"+String(m).padStart(2,"0")+"-"+String(d).padStart(2,"0");
}

export function parseReceipt(text){
  const lines=String(text||"").split(/\r?\n/).map(clean).filter(Boolean);
  const out={ merchant:"", date:parseDate(text||""), subtotal:null, tax:null, tip:null, total:null, items:[] };
  const found={};
  for(const line of lines){
    const amt=lastMoney(line);
    if(amt==null) continue;
    let hit=false;
    for(const [k,rx] of KEYS){
      if(rx.test(line) && !(k==="total" && /sub/i.test(line))){
        // Prefer the last "total" on the receipt (the real one is usually at the bottom) and the first of the others.
        if(k==="total" || found[k]==null){ found[k]=amt; }
        hit=true; break;
      }
    }
    if(!hit && !SKIP.test(line) && amt>0 && amt<200000){
      const name=line.replace(MONEY,"").replace(/[\s.:-]+$/,"").replace(/^\s*\d+\s*[xX@]?\s*/,"").trim();
      if(name && /[a-zA-Z]{2,}/.test(name)) out.items.push({ name:name.slice(0,60), cents:amt });
    }
  }
  Object.assign(out, found);
  if(out.total==null && out.subtotal!=null) out.total = out.subtotal + (out.tax||0) + (out.tip||0);
  if(out.total==null && out.items.length){ out.total=out.items.reduce((s,i)=>s+i.cents,0); }
  if(out.total!=null && out.subtotal!=null && out.tax==null && out.tip==null && out.total>out.subtotal) out.tax = out.total-out.subtotal;
  // Merchant: the first line that reads like a name, not a number or address.
  for(const line of lines.slice(0,6)){
    if(/[a-zA-Z]{3,}/.test(line) && !/\d{3,}/.test(line) && !/receipt|welcome|thank|order|table|server|guest|date|time/i.test(line) && line.length<=40){ out.merchant=titleCase(line); break; }
  }
  return out;
}
function titleCase(s){ return s.toLowerCase().replace(/(^|[\s-])([a-z])/g, (m,p,c)=>p+c.toUpperCase()).replace(/\b(Of|And|The|At)\b/g, w=>w.toLowerCase()); }
