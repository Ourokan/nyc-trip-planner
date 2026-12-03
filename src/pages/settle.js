// Settle Up: receipt photo → OCR → expense, split between people, balances, and the fewest payments to square up.
import { createClient } from "@supabase/supabase-js";
import "../styles/base.css";
import "../styles/shared.css";
import "../styles/settle.css";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "../config.js";
import { todayNY, fmtDay, shortDate } from "../lib/time.js";
import { toCents, fromCents, fmtCents, splitEqual, balances, simplify, totals } from "../lib/settle.js";
import { parseReceipt } from "../lib/receipt.js";
import { TripShared } from "../shared.js";

const $ = id => document.getElementById(id);
const statusEl = $("status");
const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const T = TripShared(sb);

let people = [], expenses = [], shares = [], payments = [], schedItems = [];
let open = null;        // the open editor: { key:"new"|"edit:<id>"|"pay:<from>:<to>", draft, fresh }
let deferred = false;
let pending = null;     // { file, previewUrl, ocr, engine } for a photo that's been read but not saved yet

function el(tag, cls, text){ const e=document.createElement(tag); if(cls) e.className=cls; if(text!=null) e.textContent=text; return e; }
function setStatus(t){ statusEl.textContent=t||""; }
function personName(id){ const p=people.find(x=>x.device_id===id); return p ? p.name : "Someone"; }
function isMe(id){ return id===T.id; }
function receiptUrl(path){ return path ? sb.storage.from("receipts").getPublicUrl(path).data.publicUrl : null; }
function expenseView(e){ return { ...e, shares: shares.filter(s=>s.expense_id===e.id).map(s=>({ person:s.person, cents:s.cents })) }; }
function payView(p){ return { from:p.from_person, to:p.to_person, cents:p.cents, deleted_at:p.deleted_at }; }

// ---------- data ----------
async function load(force){
  const [pr, er, sr, yr, ir] = await Promise.all([
    sb.from("people").select("device_id,name,first_seen").order("first_seen"),
    sb.from("expenses").select("*").order("spent_on",{ascending:false}).order("created_at",{ascending:false}),
    sb.from("expense_shares").select("*"),
    sb.from("payments").select("*").is("deleted_at",null).order("paid_on",{ascending:false}).order("created_at",{ascending:false}),
    sb.from("schedule_items").select("id,name,day,category").is("deleted_at",null).order("day").order("position"),
  ]);
  if(er.error || sr.error){ setStatus("Couldn't load expenses. Refresh to try again."); return; }
  people = pr.data||[]; expenses = er.data||[]; shares = sr.data||[]; payments = yr.data||[]; schedItems = ir.data||[];
  // Make sure you're on the list even before your first expense.
  if(T.rawName() && !people.some(p=>p.device_id===T.id)) people.push({ device_id:T.id, name:T.rawName(), first_seen:new Date().toISOString() });
  if(!force && T.busyTyping()){ deferred=true; return; }
  if(open && open.key.startsWith("edit:") && !expenses.some(e=>"edit:"+e.id===open.key)) open=null;
  render();
}
document.addEventListener("focusout",()=>{ setTimeout(()=>{ if(deferred && !T.busyTyping()){ deferred=false; render(); } },0); });
let timer=null;
const reload=()=>{ clearTimeout(timer); timer=setTimeout(()=>load(),250); };
sb.channel("settle-live")
  .on("postgres_changes",{event:"*",schema:"public",table:"expenses"},reload)
  .on("postgres_changes",{event:"*",schema:"public",table:"expense_shares"},reload)
  .on("postgres_changes",{event:"*",schema:"public",table:"payments"},reload)
  .on("postgres_changes",{event:"*",schema:"public",table:"people"},reload)
  .subscribe();

// Someone who hasn't opened the app yet can still be part of a split. When they later pick the same name,
// the "Is that you?" flow folds this placeholder into their phone (shares and all).
async function addGhostPerson(name){
  name=name.trim().slice(0,40); if(!name) return null;
  const existing=people.find(p=>p.name.trim().toLowerCase()===name.toLowerCase());
  if(existing) return existing.device_id;
  const id="name-"+(crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36)+Math.random().toString(36).slice(2));
  const { error } = await sb.from("people").insert({ device_id:id, name, updated_at:new Date().toISOString() });
  if(error){ T.toast("Couldn't add "+name+"."); return null; }
  people.push({ device_id:id, name, first_seen:new Date().toISOString() });
  return id;
}

// ---------- OCR ----------
async function readReceipt(file){
  // Downscale on the phone first: faster OCR, smaller upload.
  const bitmap=await createImageBitmap(file).catch(()=>null);
  let blob=file;
  if(bitmap){
    const max=1600, scale=Math.min(1, max/Math.max(bitmap.width,bitmap.height));
    const c=document.createElement("canvas"); c.width=Math.round(bitmap.width*scale); c.height=Math.round(bitmap.height*scale);
    c.getContext("2d").drawImage(bitmap,0,0,c.width,c.height);
    blob=await new Promise(res=>c.toBlob(res,"image/jpeg",0.85));
  }
  const previewUrl=URL.createObjectURL(blob);
  $("receiptPreview").src=previewUrl; $("ocrBox").hidden=false; $("addBtns").hidden=true;
  setOcr("Uploading the photo…", 5);
  // Upload first, so a Gemini-backed read (if the key is set up) can fetch it server-side.
  const path=todayNY()+"/"+(crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36))+".jpg";
  const up=await sb.storage.from("receipts").upload(path, blob, { contentType:"image/jpeg", upsert:false });
  const receiptPath = up.error ? null : path;
  if(up.error) console.warn("receipt upload", up.error);
  let result=null, engine="";
  if(receiptPath){
    setOcr("Reading the receipt…", 20);
    try{
      const { data, error } = await sb.functions.invoke("place-search",{ body:{ ocr:{ path:receiptPath } } });
      if(!error && data && data.receipt){ result=normalizeServer(data.receipt); engine="gemini"; }
    }catch(e){}
  }
  if(!result){
    setOcr("Reading the receipt on this phone…", 25);
    try{
      const { createWorker } = await import("tesseract.js");
      const worker=await createWorker("eng", 1, { logger: m=>{ if(m.status==="recognizing text") setOcr("Reading the receipt… "+Math.round(m.progress*100)+"%", 25+m.progress*70); } });
      const { data } = await worker.recognize(blob);
      await worker.terminate();
      result=parseReceipt(data.text); result.text=data.text; engine="tesseract";
    }catch(e){ console.error(e); result=parseReceipt(""); engine="none"; }
  }
  setOcr("Done. Check the numbers below.", 100);
  pending={ receiptPath, previewUrl, ocr:result, engine };
  open={ key:"new", fresh:true, draft:draftFrom(result) };
  render();
}
function setOcr(text, pct){ $("ocrText").textContent=text; $("ocrBar").style.width=pct+"%"; }
function normalizeServer(r){
  const c=v=> v==null ? null : (typeof v==="number" ? Math.round(v*100) : toCents(v));
  return { merchant:r.merchant||"", date:r.date||null, subtotal:c(r.subtotal), tax:c(r.tax), tip:c(r.tip), total:c(r.total),
    items:Array.isArray(r.items) ? r.items.map(i=>({ name:String(i.name||"").slice(0,60), cents:c(i.amount)||0 })) : [] };
}
function draftFrom(r){
  return { description: r.merchant||"", merchant:r.merchant||"", date: r.date||todayNY(),
    total: r.total!=null ? fromCents(r.total) : "", tax: r.tax!=null ? fromCents(r.tax) : "", tip: r.tip!=null ? fromCents(r.tip) : "",
    paidBy:T.id, who:new Set(people.map(p=>p.device_id)), custom:false, amounts:{}, note:"", itemId:"" };
}
$("receiptFile").addEventListener("change", e=>{ const f=e.target.files[0]; e.target.value=""; if(f) readReceipt(f); });
$("receiptPick").addEventListener("change", e=>{ const f=e.target.files[0]; e.target.value=""; if(f) readReceipt(f); });
$("manualBtn").addEventListener("click", ()=>{ pending=null; open={ key:"new", fresh:true, draft:draftFrom({}) }; render(); });

// ---------- expense editor ----------
function editor(existing){
  const key = existing ? "edit:"+existing.id : "new";
  if(!open || open.key!==key || !open.draft){
    const d=existing ? { description:existing.description, merchant:existing.merchant||"", date:existing.spent_on,
      total:fromCents(existing.total_cents), tax: existing.tax_cents!=null ? fromCents(existing.tax_cents) : "", tip: existing.tip_cents!=null ? fromCents(existing.tip_cents) : "",
      paidBy:existing.paid_by, who:new Set(shares.filter(s=>s.expense_id===existing.id).map(s=>s.person)), custom:false, amounts:{}, note:existing.note||"", itemId:existing.schedule_item_id||"" } : draftFrom({});
    if(existing){
      const sh=shares.filter(s=>s.expense_id===existing.id);
      const even=splitEqual(existing.total_cents, sh.map(s=>s.person));
      d.custom = sh.some(s=>{ const e=even.find(x=>x.id===s.person); return !e || e.cents!==s.cents; });
      for(const s of sh) d.amounts[s.person]=fromCents(s.cents);
    }
    open={ key, fresh:open&&open.key===key&&open.fresh, draft:d };
  }
  const d=open.draft;
  const box=el("div","editor"); box.setAttribute("role","group"); box.setAttribute("aria-label", existing ? "Edit "+existing.description : "New expense");
  if(!existing && pending){
    const n=el("div","ocr-note");
    n.append(el("span", "ok", pending.engine==="gemini" ? "✓ Read by Google" : pending.engine==="tesseract" ? "✓ Read on this phone" : "Couldn't read the photo"),
      el("span","", pending.engine==="none" ? "Type the amounts in." : "Check the merchant and total. The photo stays with the expense."));
    box.append(n);
    if(pending.ocr.items && pending.ocr.items.length){
      const L=el("div","items"); for(const i of pending.ocr.items.slice(0,30)){ const r=el("div"); r.append(el("span","",i.name), el("span","",fmtCents(i.cents))); L.append(r); } box.append(L);
    }
  }
  const lab=(t,ctrl,cls)=>{ const l=el("label",cls||""); l.append(t,ctrl); return l; };
  const inp=(type,prop,attrs)=>{ const i=el("input"); i.type=type; i.value=d[prop]||""; Object.assign(i,attrs||{}); i.dataset.focusKey="exp:"+key+":"+prop; i.addEventListener("input",()=>{ d[prop]=i.value; if(prop==="total") paintSplit(); }); return i; };
  const desc=inp("text","description",{ maxLength:120, placeholder:"e.g. Dinner at Katz's" });
  const merch=inp("text","merchant",{ maxLength:120, placeholder:"Who you paid" });
  const date=inp("date","date",{ required:true });
  const total=inp("number","total",{ min:0, step:"0.01", inputMode:"decimal", placeholder:"0.00" });
  const tax=inp("number","tax",{ min:0, step:"0.01", inputMode:"decimal", placeholder:"optional" });
  const tip=inp("number","tip",{ min:0, step:"0.01", inputMode:"decimal", placeholder:"optional" });
  const r1=el("div","row two"); r1.append(lab("What",desc), lab("Merchant",merch));
  const r2=el("div","row three-m"); r2.append(lab("Total $",total), lab("Tax $",tax), lab("Tip $",tip));
  const paid=el("select"); for(const p of people){ const o=el("option","",p.name+(isMe(p.device_id)?" (you)":"")); o.value=p.device_id; paid.append(o); }
  paid.value=d.paidBy; paid.addEventListener("change",()=>{ d.paidBy=paid.value; });
  const link=el("select"); const o0=el("option","","Not tied to a stop"); o0.value=""; link.append(o0);
  for(const it of schedItems.filter(i=>!d.date || i.day===d.date)){ const o=el("option","",shortDate(it.day)+" · "+it.name); o.value=it.id; link.append(o); }
  link.value=d.itemId; link.addEventListener("change",()=>{ d.itemId=link.value; });
  date.addEventListener("change",()=>{ open.fresh=false; render(); });   // refresh the stop list for that day
  const r3=el("div","row two"); r3.append(lab("Date",date), lab("Paid by",paid));
  const r4=el("div","row one"); r4.append(lab("Itinerary stop (optional)",link));
  // who's in
  const whoWrap=el("div"); whoWrap.append(el("div","hint","Split between"));
  const chips=el("div","chips");
  for(const p of people){
    const c=el("button","chip",p.name+(isMe(p.device_id)?" (you)":"")); c.type="button";
    c.setAttribute("aria-pressed", d.who.has(p.device_id)?"true":"false");
    c.onclick=()=>{ if(d.who.has(p.device_id)) d.who.delete(p.device_id); else d.who.add(p.device_id); c.setAttribute("aria-pressed", d.who.has(p.device_id)?"true":"false"); paintSplit(); };
    chips.append(c);
  }
  const addC=el("button","chip add","+ Someone else"); addC.type="button";
  addC.onclick=async()=>{ const nm=prompt("Their name (they can claim it later from their own phone):"); if(!nm) return; const id=await addGhostPerson(nm); if(id){ d.who.add(id); open.fresh=false; render(); } };
  chips.append(addC); whoWrap.append(chips);
  const everyone=el("div","btns");
  const allB=el("button","link","Everyone"); allB.type="button"; allB.onclick=()=>{ people.forEach(p=>d.who.add(p.device_id)); open.fresh=false; render(); };
  const noneB=el("button","link","No one"); noneB.type="button"; noneB.onclick=()=>{ d.who.clear(); open.fresh=false; render(); };
  const custB=el("button","link", d.custom ? "Split evenly instead" : "Split unevenly…"); custB.type="button"; custB.onclick=()=>{ d.custom=!d.custom; open.fresh=false; render(); };
  everyone.append(allB, noneB, custB); whoWrap.append(everyone);
  const splitBox=el("div","split-rows");
  const splitSum=el("div","split-sum");
  function paintSplit(){
    splitBox.replaceChildren();
    const ids=[...d.who], tc=toCents(d.total);
    if(!d.custom){ splitSum.className="split-sum"; splitSum.textContent = ids.length ? fmtCents(tc)+" split "+ids.length+" ways ≈ "+fmtCents(Math.round(tc/ids.length))+" each" : "Pick who's in."; return; }
    let sum=0;
    for(const id of ids){
      const r=el("div","split-row"); r.append(el("span","",personName(id)));
      const i=el("input"); i.type="number"; i.min=0; i.step="0.01"; i.inputMode="decimal"; i.value=d.amounts[id]||""; i.dataset.focusKey="exp:"+key+":amt:"+id;
      i.addEventListener("input",()=>{ d.amounts[id]=i.value; paintSplit(); });
      r.append(i); splitBox.append(r); sum+=toCents(d.amounts[id]||0);
    }
    const diff=tc-sum;
    splitSum.className="split-sum"+(diff?" bad":"");
    splitSum.textContent = diff===0 ? "Adds up to the total." : diff>0 ? fmtCents(diff)+" still unassigned" : fmtCents(-diff)+" over the total";
  }
  paintSplit();
  const note=inp("text","note",{ maxLength:300, placeholder:"optional" });
  const err=el("div","err"); err.setAttribute("role","alert");
  const btns=el("div","btns");
  const save=el("button","btn btn-primary", existing ? "Save" : "Add expense"); save.type="button";
  const cancel=el("button","btn btn-ghost","Cancel"); cancel.type="button";
  cancel.onclick=()=>{ open=null; if(!existing) clearPending(); render(); };
  save.onclick=async()=>{
    err.textContent="";
    const tc=toCents(d.total);
    if(!d.description.trim()){ err.textContent="Say what it was."; desc.focus(); return; }
    if(!(tc>0)){ err.textContent="Enter the total."; total.focus(); return; }
    if(!d.date){ err.textContent="Pick a date."; date.focus(); return; }
    if(!d.who.size){ err.textContent="Pick at least one person to split it between."; return; }
    const ids=[...d.who];
    let sh;
    if(d.custom){ sh=ids.map(id=>({ id, cents:toCents(d.amounts[id]||0) })); const sum=sh.reduce((s,x)=>s+x.cents,0); if(sum!==tc){ err.textContent="The split has to add up to the total."; return; } }
    else sh=splitEqual(tc, ids);
    save.disabled=true;
    const rec={ description:d.description.trim(), merchant:d.merchant.trim(), total_cents:tc,
      tax_cents: d.tax==="" ? null : toCents(d.tax), tip_cents: d.tip==="" ? null : toCents(d.tip),
      spent_on:d.date, paid_by:d.paidBy, paid_by_name:personName(d.paidBy), schedule_item_id:d.itemId||null, note:d.note.trim(), ...T.by() };
    const rows=sh.map(s=>({ person:s.id, person_name:personName(s.id), cents:s.cents }));
    let ok;
    if(existing) ok=await updateExpense(existing, rec, rows); else ok=await insertExpense(rec, rows);
    save.disabled=false;
    if(ok===true){ open=null; if(!existing) clearPending(); await load(true); }
    else err.textContent=ok||"That didn't save. Try again.";
  };
  btns.append(save,cancel);
  box.append(r1,r2,r3,r4,whoWrap,splitBox,splitSum,lab("Note",note),err,btns);
  if(open.fresh){ open.fresh=false; setTimeout(()=>{ (d.total?desc:total).focus(); box.scrollIntoView({block:"nearest"}); },0); }
  return box;
}
function clearPending(){ if(pending && pending.previewUrl) URL.revokeObjectURL(pending.previewUrl); pending=null; $("ocrBox").hidden=true; $("addBtns").hidden=false; }

async function insertExpense(rec, rows){
  if(!T.rawName()) await T.askName();
  const extra = pending ? { receipt_path:pending.receiptPath, ocr:{ ...pending.ocr, text:undefined, items:(pending.ocr.items||[]).slice(0,40) }, ocr_engine:pending.engine } : {};
  const { data:ins, error } = await sb.from("expenses").insert({ ...rec, ...extra, created_by:T.rawName() }).select("id").single();
  if(error) return /full/i.test(error.message||"") ? "The expense list is full." : "That didn't save. Try again.";
  const { error:e2 } = await sb.from("expense_shares").insert(rows.map(r=>({ ...r, expense_id:ins.id })));
  if(e2){ await sb.from("expenses").delete().eq("id",ins.id); return "Couldn't save the split. Try again."; }
  const msg="Added "+rec.description+" ("+fmtCents(rec.total_cents)+").";
  setStatus(msg);
  T.toast(msg, async()=>{ T.ok(await sb.from("expenses").delete().eq("id",ins.id)); await load(true); });
  return true;
}
async function updateExpense(existing, rec, rows){
  const prev={ ...existing }; const prevShares=shares.filter(s=>s.expense_id===existing.id).map(s=>({ expense_id:s.expense_id, person:s.person, person_name:s.person_name, cents:s.cents }));
  const { error } = await sb.from("expenses").update(rec).eq("id",existing.id);
  if(error) return "That didn't save. Try again.";
  await sb.from("expense_shares").delete().eq("expense_id",existing.id);
  const { error:e2 } = await sb.from("expense_shares").insert(rows.map(r=>({ ...r, expense_id:existing.id })));
  if(e2) return "Saved the expense but not the split. Edit it again.";
  T.toast("Updated "+rec.description+".", async()=>{
    const { id, created_at, created_by, ...rest } = prev;
    T.ok(await sb.from("expenses").update({ ...rest, ...T.by() }).eq("id",id));
    await sb.from("expense_shares").delete().eq("expense_id",id);
    T.ok(await sb.from("expense_shares").insert(prevShares));
    await load(true);
  });
  return true;
}
async function removeExpense(e){
  const { error } = await sb.from("expenses").update({ deleted_at:new Date().toISOString(), ...T.by() }).eq("id",e.id);
  if(error){ setStatus("Couldn't remove that."); return; }
  e.deleted_at=new Date().toISOString(); render();
  T.toast("Removed "+e.description+".", async()=>{ T.ok(await sb.from("expenses").update({ deleted_at:null, ...T.by() }).eq("id",e.id)); await load(true); });
}

// ---------- payments ----------
async function recordPayment(from, to, cents, method){
  if(!T.rawName()) await T.askName();
  const rec={ from_person:from, from_name:personName(from), to_person:to, to_name:personName(to), cents, paid_on:todayNY(), method:method||"", created_by:T.rawName() };
  const { data:ins, error } = await sb.from("payments").insert(rec).select("id").single();
  if(error){ T.toast("Couldn't record that payment."); return; }
  const msg=personName(from)+" paid "+personName(to)+" "+fmtCents(cents)+".";
  setStatus(msg);
  T.toast(msg, async()=>{ T.ok(await sb.from("payments").delete().eq("id",ins.id)); await load(true); });
  await load(true);
}
async function removePayment(p){
  const { error } = await sb.from("payments").update({ deleted_at:new Date().toISOString() }).eq("id",p.id);
  if(error){ setStatus("Couldn't remove that."); return; }
  payments=payments.filter(x=>x.id!==p.id); render();
  T.toast("Removed that payment.", async()=>{ T.ok(await sb.from("payments").update({ deleted_at:null }).eq("id",p.id)); await load(true); });
}
function venmoUrl(cents, note){
  const q=new URLSearchParams({ txn:"pay", amount:fromCents(cents), note }); return "https://venmo.com/?"+q.toString();
}
function paymentEditor(from, to, suggested){
  const key="pay:"+from+":"+to;
  if(!open || open.key!==key || !open.draft) open={ key, fresh:true, draft:{ amount:fromCents(suggested), method:"" } };
  const d=open.draft;
  const box=el("div","editor"); box.setAttribute("role","group"); box.setAttribute("aria-label","Record a payment");
  const lab=(t,ctrl)=>{ const l=el("label"); l.append(t,ctrl); return l; };
  const amt=el("input"); amt.type="number"; amt.min=0; amt.step="0.01"; amt.inputMode="decimal"; amt.value=d.amount; amt.dataset.focusKey="pay-amt"; amt.addEventListener("input",()=>{ d.amount=amt.value; });
  const how=el("select"); for(const m of ["","Venmo","Zelle","Cash","Apple Cash","PayPal","Other"]){ const o=el("option","",m||"How (optional)"); o.value=m; how.append(o); } how.value=d.method; how.addEventListener("change",()=>{ d.method=how.value; });
  const r=el("div","row two"); r.append(lab(personName(from)+" paid "+personName(to)+" $",amt), lab("How",how));
  const btns=el("div","btns");
  const save=el("button","btn btn-primary","Record payment"); save.type="button";
  const cancel=el("button","btn btn-ghost","Cancel"); cancel.type="button"; cancel.onclick=()=>{ open=null; render(); };
  save.onclick=async()=>{ const c=toCents(d.amount); if(!(c>0)){ amt.focus(); return; } save.disabled=true; open=null; await recordPayment(from, to, c, d.method); };
  btns.append(save,cancel); box.append(r,btns);
  if(open.fresh){ open.fresh=false; setTimeout(()=>{ amt.focus(); amt.select(); },0); }
  return box;
}

// ---------- render ----------
function render(){ T.preserveFocus(()=>{ renderForm(); renderBalances(); renderExpenses(); renderPayments(); }); }
function renderForm(){
  const slot=$("formSlot"); slot.replaceChildren();
  if(open && open.key==="new") slot.append(editor(null));
}
function renderBalances(){
  const live=expenses.filter(e=>!e.deleted_at).map(expenseView);
  const bal=balances(live, payments.map(payView));
  const tot=totals(live);
  $("totalSpent").textContent = tot.total ? fmtCents(tot.total)+" spent" : "";
  const wrap=$("balances"); wrap.replaceChildren();
  const ids=[...new Set([...people.map(p=>p.device_id), ...bal.keys()])].filter(id=>bal.has(id) || tot.paid.has(id) || tot.owed.has(id));
  if(!ids.length){ wrap.append(el("div","empty","No expenses yet. Snap a receipt or add one by hand.")); }
  ids.sort((a,b)=>(bal.get(b)||0)-(bal.get(a)||0));
  for(const id of ids){
    const n=bal.get(id)||0;
    const row=el("div","bal");
    const left=el("div"); left.append(el("div","who"+(isMe(id)?" me":""),personName(id)), el("div","sub","Paid "+fmtCents(tot.paid.get(id)||0)+" · their share "+fmtCents(tot.owed.get(id)||0)));
    const net=el("div","net "+(n>0?"pos":n<0?"neg":"zero"), n>0 ? "is owed "+fmtCents(n) : n<0 ? "owes "+fmtCents(-n) : "even");
    row.append(left,net); wrap.append(row);
  }
  const sl=$("settleList"); sl.replaceChildren();
  const tx=simplify(bal);
  if(!tx.length){ sl.append(el("div","empty", ids.length ? "Everyone's square." : "Nothing to settle yet.")); return; }
  for(const t of tx){
    const row=el("div","settle");
    row.append(el("b","",personName(t.from)), " pays ", el("b","",personName(t.to)), " ", el("b","amt",fmtCents(t.cents)));
    const acts=el("div","acts");
    if(isMe(t.from)){ const v=el("a","link","Open Venmo"); v.href=venmoUrl(t.cents, "NYC trip"); v.target="_blank"; v.rel="noopener"; acts.append(v); }
    const mark=el("button","link","Mark as paid"); mark.type="button"; mark.dataset.focusKey="pay:"+t.from+":"+t.to;
    mark.onclick=()=>{ open={ key:"pay:"+t.from+":"+t.to, fresh:true, draft:null }; render(); };
    acts.append(mark); row.append(acts); sl.append(row);
    if(open && open.key==="pay:"+t.from+":"+t.to) sl.append(paymentEditor(t.from, t.to, t.cents));
  }
}
function renderExpenses(){
  const wrap=$("expenses"); wrap.replaceChildren();
  const live=expenses.filter(e=>!e.deleted_at);
  $("expCount").textContent=live.length;
  if(!live.length){ wrap.append(el("div","empty","Nothing yet.")); return; }
  let lastDay=null;
  for(const e of live){
    if(e.spent_on!==lastDay){ wrap.append(el("div","exp-day",fmtDay(e.spent_on))); lastDay=e.spent_on; }
    const row=el("div","exp"); row.dataset.id=e.id;
    const url=receiptUrl(e.receipt_path);
    if(url){ const img=el("img","thumb"); img.src=url; img.alt="Receipt for "+e.description; img.loading="lazy"; img.onclick=()=>lightbox(url); row.append(img); }
    else { const ph=el("div","thumb none","🧾"); row.append(ph); }
    const body=el("div");
    body.append(el("div","name",e.description));
    const sh=shares.filter(s=>s.expense_id===e.id);
    const names=sh.map(s=>personName(s.person));
    const even=splitEqual(e.total_cents, sh.map(s=>s.person)).every(x=>sh.find(s=>s.person===x.id)?.cents===x.cents);
    body.append(el("div","meta",[e.merchant && e.merchant!==e.description ? e.merchant : "", "Paid by "+personName(e.paid_by), names.length ? (even ? "Split "+names.length+" ways" : "Custom split")+": "+names.join(", ") : "No one assigned"].filter(Boolean).join(" · ")));
    const bits=[]; if(e.tax_cents!=null) bits.push("tax "+fmtCents(e.tax_cents)); if(e.tip_cents!=null) bits.push("tip "+fmtCents(e.tip_cents)); if(e.note) bits.push(e.note);
    if(bits.length) body.append(el("div","meta",bits.join(" · ")));
    const it=e.schedule_item_id && schedItems.find(i=>i.id===e.schedule_item_id);
    if(it) body.append(el("div","link-item","📍 "+it.name));
    const key="edit:"+e.id;
    if(open && open.key===key){ body.append(editor(e)); }
    else{
      const menuFor=()=>({ title:e.description, items:[
        { label:"Edit…", fn:()=>{ open={ key, fresh:true, draft:null }; render(); } },
        ...(url ? [{ label:"View receipt", fn:()=>lightbox(url) }] : []),
        "-",
        { label:"Remove", danger:true, fn:()=>removeExpense(e) }
      ]});
      const acts=el("div","acts");
      const more=el("button","link","More"); more.type="button"; more.setAttribute("aria-haspopup","menu"); more.setAttribute("aria-label","More options for "+e.description); more.dataset.focusKey="more:"+e.id;
      more.onclick=(ev)=>{ const r=more.getBoundingClientRect(); T.openMenu({ ...menuFor(), x:r.left, y:r.bottom+4, focusFirst:ev.detail===0, returnTo:more }); };
      acts.append(more); body.append(acts);
      T.contextMenuFor(row, menuFor, ".editor, input, select");
      if(e.created_by) body.append(el("div","byline","Added by "+e.created_by+(e.ocr_engine && e.ocr_engine!=="none" ? " · from a receipt photo" : "")));
    }
    row.append(body, el("div","amt",fmtCents(e.total_cents)));
    wrap.append(row);
  }
}
function renderPayments(){
  const wrap=$("payments"); wrap.replaceChildren();
  $("payCount").textContent=payments.length;
  if(!payments.length){ wrap.append(el("div","empty","None yet.")); return; }
  for(const p of payments){
    const row=el("div","pay");
    row.append(el("b","",personName(p.from_person)), " paid ", el("b","",personName(p.to_person)), " ", el("b","",fmtCents(p.cents)), el("span","when",shortDate(p.paid_on)+(p.method?" · "+p.method:"")+(p.created_by?" · by "+p.created_by:"")));
    const acts=el("div","acts"); const rm=el("button","link danger","Remove"); rm.type="button"; rm.onclick=()=>removePayment(p); acts.append(rm); row.append(acts);
    wrap.append(row);
  }
}
let lb=null;
function lightbox(url){
  if(!lb){ lb=el("dialog","lightbox"); const x=el("button","close","✕"); x.type="button"; x.setAttribute("aria-label","Close"); x.onclick=()=>lb.close(); lb.append(el("img"), x); lb.addEventListener("click",e=>{ if(e.target===lb) lb.close(); }); document.body.append(lb); }
  lb.querySelector("img").src=url; lb.showModal();
}

$("trashBtn").addEventListener("click",()=>T.openTrash({
  load: async()=>{
    const { data, error } = await sb.from("expenses").select("id,description,total_cents,spent_on,deleted_at,updated_by").not("deleted_at","is",null).order("deleted_at",{ascending:false});
    if(error) throw error;
    return data.map(r=>({ ...r, name:r.description, sub:fmtCents(r.total_cents)+" · "+fmtDay(r.spent_on), by:r.updated_by }));
  },
  restore: async(r)=>{ T.ok(await sb.from("expenses").update({ deleted_at:null, ...T.by() }).eq("id",r.id)); await load(true); },
  purge: async(r)=>{ T.ok(await sb.from("expenses").delete().eq("id",r.id)); }
}));

T.onNameChange(async n=>{ await Promise.all([
  sb.from("expenses").update({ paid_by_name:n }).eq("paid_by",T.id),
  sb.from("expense_shares").update({ person_name:n }).eq("person",T.id),
]); load(true); });
T.onOnline(()=>load(true));
load().then(()=>T.maybeAskName());
