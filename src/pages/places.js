// Places page: look up places, sort them into lists, vote, comment, and pick from the holiday and nerd packs.
import { createClient } from "@supabase/supabase-js";
import "../styles/base.css";
import "../styles/shared.css";
import "../styles/places.css";
import { SUPABASE_URL, SUPABASE_ANON_KEY, TRIP_START, TRIP_END, CATS, normCat } from "../config.js";
import { shortDate } from "../lib/time.js";
import { settingOf } from "../lib/hours.js";
import { TripShared } from "../shared.js";
import { TripMaps } from "../maps.js";

  const $ = id => document.getElementById(id);
  const statusEl = $("status");
  let places = [], votes = [], comments = [], events = [], eventsById = new Map();
  let tally = ()=>({ up:0, down:0, upNames:[], downNames:[], mine:0, legacy:false });
  const openThreads = new Set();
  let editing = null;   // {id, draft, fresh} for the description editor; survives live re-renders
  let deferred = false;

  const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const T = TripShared(sb);

  function el(tag, cls, text){ const e=document.createElement(tag); if(cls) e.className=cls; if(text!=null) e.textContent=text; return e; }
  function bullet(cat){ const c=CATS[cat]||CATS.other; const b=el("span","bullet "+c.cls,c.letter); b.setAttribute("aria-hidden","true"); return b; }
  function score(p){ const t=tally(p.id); return t.up-t.down; }
  function setStatus(t){ statusEl.textContent=t||""; }
  function mapsUrl(p){
    if(p.maps_url) return p.maps_url;
    return "https://www.google.com/maps/search/?api=1&query="+encodeURIComponent([p.name,p.address||p.neighborhood,"New York"].filter(Boolean).join(", "));
  }
  function appendSummary(parent,p){
    if(p.description){
      parent.append(el("div","desc",p.description));
      parent.append(el("div","ai-note", p.description_by ? "Description by "+p.description_by : "Custom description"));
      return;
    }
    if(!p.summary) return;
    parent.append(el("div","desc",p.summary));
    if(p.summary_ai) parent.append(el("div","ai-note","Summarized with Gemini"));
  }
  function isLink(q){ return /^https?:\/\//i.test(q) || /^(maps\.app\.goo\.gl|goo\.gl|(www\.|maps\.)?google\.)/i.test(q); }
  function ratingText(p){
    if(p.rating==null) return "";
    return "★ "+Number(p.rating).toFixed(1)+(p.rating_count!=null?" ("+Number(p.rating_count).toLocaleString()+")":"");
  }

  // ---------- data ----------
  async function load(force){
    const [pr, vr, cr, hr, er] = await Promise.all([
      sb.from("places").select("*").is("deleted_at", null).order("created_at"),
      sb.from("votes").select("place_id,voter_id,voter_name,value"),
      sb.from("comments").select("*").not("place_id","is",null),
      sb.from("trip_settings").select("value").eq("key","home").maybeSingle(),
      sb.from("seasonal_events").select("*").order("sort")
    ]);
    if(pr.error){ setStatus("Couldn't load the list. Refresh to try again."); return; }
    places = pr.data; votes = vr.data||[]; comments = cr.data||[];
    home = hr && hr.data ? hr.data.value : null;
    events = er && er.data || [];
    eventsById = new Map(events.map(e=>[e.id,e]));
    tally = T.tally(votes);
    if(editing && !places.some(x=>x.id===editing.id)) editing=null;
    // Don't redraw under someone mid-typing; catch up when they leave the field.
    if(!force && T.busyTyping()){ deferred=true; return; }
    render();
  }
  document.addEventListener("focusout",()=>{ setTimeout(()=>{
    if(deferred && !T.busyTyping()){ deferred=false; render(); }
  },0); });

  async function addPlace(p){
    const rec = {
      name:p.name, category:normCat(p.category), type:p.type||"", neighborhood:p.neighborhood||"",
      address:p.address||"", google_place_id:p.google_place_id||null, maps_url:p.maps_url||null,
      rating:p.rating??null, rating_count:p.rating_count??null,
      summary:(p.summary||"").slice(0,1000), summary_ai:!!p.summary_ai,
      lat:p.lat??null, lng:p.lng??null,
      hours:p.hours??null, hours_text:p.hours_text??null, hours_current:p.hours_current??null, hours_checked_at:p.hours_checked_at??null,
      event_id:p.event_id??null, needs_booking:!!p.needs_booking, setting:p.setting||"",
      ...T.byNew()
    };
    const { data:ins, error } = await sb.from("places").insert(rec).select("id").single();
    if(error){
      if(error.code==="23505") setStatus(rec.name+" is already on the list.");
      else if(/full/i.test(error.message||"")) setStatus("The list is full (500 places max). Remove some first.");
      else setStatus("Couldn't add "+rec.name+". Try again.");
      return false;
    }
    setStatus("Added "+rec.name+".");
    T.toast("Added "+rec.name+" to "+CATS[rec.category].label+".", async()=>{ T.ok(await sb.from("places").delete().eq("id",ins.id)); await load(true); });
    await load();
    return true;
  }

  async function castVote(p, value){
    const before = votes.slice();
    votes = votes.filter(v=>!(v.place_id===p.id && v.voter_id===T.id));        // optimistic
    if(value) votes.push({ place_id:p.id, voter_id:T.id, voter_name:T.rawName(), value });
    tally = T.tally(votes); render();
    const { error } = await T.vote(p.id, value);
    if(error){ votes = before; tally = T.tally(votes); render(); setStatus("Couldn't save that vote."); }
  }
  async function clearLegacyVotes(p){
    const { error } = await sb.from("votes").delete().eq("place_id",p.id).eq("voter_id","legacy");
    if(error) setStatus("Couldn't clear those votes."); else await load(true);
  }

  async function removePlace(p){
    const { error } = await sb.from("places").update({ deleted_at:new Date().toISOString(), ...T.by() }).eq("id", p.id);
    if(error){ setStatus("Couldn't remove "+p.name+"."); return; }
    places = places.filter(x=>x.id!==p.id); render();
    setStatus("Removed "+p.name+".");
    T.toast("Removed "+p.name+".", async()=>{
      T.ok(await sb.from("places").update({ deleted_at:null, ...T.by() }).eq("id", p.id));
      await load(true);
    });
  }

  async function toggleBooking(p){
    const prev=!!p.needs_booking, next=!prev;
    p.needs_booking=next; render();
    const { error } = await sb.from("places").update({ needs_booking:next, ...T.by() }).eq("id", p.id);
    if(error){ p.needs_booking=prev; render(); setStatus("Couldn't update "+p.name+"."); return; }
    T.toast(next ? p.name+" needs a reservation. It'll show as “Needs booking” when scheduled." : p.name+": no reservation needed.", async()=>{
      T.ok(await sb.from("places").update({ needs_booking:prev, ...T.by() }).eq("id", p.id)); p.needs_booking=prev; render();
    });
  }

  async function movePlace(p, cat){
    const prev = p.category;
    p.category = cat; render();                       // optimistic
    const { error } = await sb.from("places").update({ category:cat, ...T.by() }).eq("id", p.id);
    if(error){ p.category = prev; render(); setStatus("Couldn't move "+p.name+"."); return; }
    setStatus("Moved "+p.name+" to "+CATS[cat].label+".");
    T.toast("Moved "+p.name+" to "+CATS[cat].label+".", async()=>{
      T.ok(await sb.from("places").update({ category:prev, ...T.by() }).eq("id", p.id));
      p.category = prev; render();
    });
  }

  async function saveDescription(p, text){
    text = (text||"").trim().slice(0,500);
    if(text === (p.summary||"").trim()) text = "";   // unchanged from Google's = no custom description
    const prev = { description:p.description||"", description_by:p.description_by||"" };
    const upd = { description:text, description_by: text ? T.rawName() : "", ...T.by() };
    const { error } = await sb.from("places").update(upd).eq("id", p.id);
    if(error){ setStatus("Couldn't save that description."); return false; }
    Object.assign(p, upd); editing = null; render();
    const msg = text ? "Saved the description for "+p.name+"." : "Reset "+p.name+" to Google's description.";
    setStatus(msg);
    T.toast(msg, async()=>{
      T.ok(await sb.from("places").update({ ...prev, ...T.by() }).eq("id", p.id));
      Object.assign(p, prev); render();
    });
    return true;
  }

  function descEditor(p){
    const box=el("div","desc-editor");
    const ta=el("textarea"); ta.maxLength=500; ta.value=editing.draft;
    ta.setAttribute("aria-label","Description for "+p.name);
    ta.placeholder="What should everyone know about this place?";
    ta.addEventListener("input",()=>{ editing.draft=ta.value; });
    const btns=el("div","btns");
    const save=el("button","btn btn-primary btn-sm","Save"); save.type="button";
    const cancel=el("button","btn btn-ghost btn-sm","Cancel"); cancel.type="button";
    save.onclick=async()=>{ save.disabled=true; if(!(await saveDescription(p, editing.draft))) save.disabled=false; };
    cancel.onclick=()=>{ editing=null; render(); };
    ta.addEventListener("keydown",e=>{
      if(e.key==="Escape"){ e.preventDefault(); cancel.click(); }
      if(e.key==="Enter" && (e.ctrlKey||e.metaKey)){ e.preventDefault(); save.click(); }
    });
    btns.append(save,cancel,el("span","hint","Everyone sees this instead of Google's summary."));
    box.append(ta,btns);
    if(editing.fresh){ editing.fresh=false; setTimeout(()=>{ ta.focus(); ta.setSelectionRange(ta.value.length,ta.value.length); },0); }
    return box;
  }

  // ---------- context menu (shared implementation in TripShared) ----------
  const SETTING_LABEL={ indoor:"Indoors", outdoor:"Outdoors", mixed:"Indoor & outdoor" };
  function menuFor(p){
    const cur=normCat(p.category);
    const items=[];
    for(const c of ["attraction","restaurant","location","shopping","other"]) if(c!==cur) items.push({ label:"Move to "+CATS[c].label, fn:()=>movePlace(p,c) });
    items.push("-");
    items.push({ label: p.description ? "Edit description…" : "Write a description…", fn:()=>{ editing={ id:p.id, draft:p.description||p.summary||"", fresh:true }; render(); } });
    if(p.description) items.push({ label: p.summary ? "Reset to Google's description" : "Clear description", fn:()=>saveDescription(p,"") });
    items.push({ label: p.needs_booking ? "No reservation needed" : "Needs a reservation", fn:()=>toggleBooking(p) });
    const st=settingOf(p, eventsById);
    for(const [v,l] of Object.entries(SETTING_LABEL)) if(v!==st) items.push({ label:"Mark as "+l.toLowerCase()+(p.setting ? "" : " (now: "+SETTING_LABEL[st].toLowerCase()+", guessed)"), fn:()=>setSetting(p,v) });
    items.push({ label: openThreads.has(p.id) ? "Hide comments" : "Comments", fn:()=>toggleThread(p.id) });
    if(tally(p.id).legacy) items.push({ label:"Clear earlier votes", fn:()=>clearLegacyVotes(p) });
    items.push("-");
    items.push({ label:"Open in Google Maps", fn:()=>window.open(mapsUrl(p),"_blank","noopener") });
    items.push({ label:"Remove", danger:true, fn:()=>removePlace(p) });
    return { title:p.name, items };
  }
  function openMenu(p, x, y, focusFirst, returnTo){ T.openMenu({ ...menuFor(p), x, y, focusFirst, returnTo }); }
  async function setSetting(p, v){
    const prev=p.setting||"";
    p.setting=v; render();
    const { error } = await sb.from("places").update({ setting:v, ...T.by() }).eq("id", p.id);
    if(error){ p.setting=prev; render(); setStatus("Couldn't update "+p.name+"."); return; }
    T.toast(p.name+" marked as "+SETTING_LABEL[v].toLowerCase()+". The itinerary uses this for rain plans.", async()=>{
      T.ok(await sb.from("places").update({ setting:prev, ...T.by() }).eq("id", p.id)); p.setting=prev; render();
    });
  }

  // ---------- render ----------
  function renderList(cat, container, countEl){
    const items = places.filter(p=>normCat(p.category)===cat)
      .sort((a,b)=>(a.neighborhood||"~").localeCompare(b.neighborhood||"~") || score(b)-score(a) || a.name.localeCompare(b.name));
    countEl.textContent = items.length;
    container.replaceChildren();
    if(!items.length){
      if(cat!=="other") container.append(el("div","empty", "No "+CATS[cat].label.toLowerCase()+" yet. Look one up above."));
      return 0;
    }
    let lastHood=null;
    for(const p of items){
      const hood=p.neighborhood||"Neighborhood unknown";
      if(hood!==lastHood){ container.append(el("div","hood",hood)); lastHood=hood; }
      const t=tally(p.id);
      const row=el("div","item"+(t.down>t.up?" down":""));
      const top=el("div","item-top");
      const main=el("div","item-main");
      main.append(el("div","item-name",p.name));
      const bits=[p.type,ratingText(p),p.address].filter(Boolean);
      if(bits.length) main.append(el("div","meta",bits.join(" · ")));
      appendSummary(main,p);
      if(p.needs_booking) main.append(el("div","resv","🎟 Reservation needed"));
      if(p.setting) main.append(el("div","setting",(p.setting==="outdoor"?"🌳 Outdoors":p.setting==="mixed"?"🌳 Indoor & outdoor":"🏛 Indoors")));
      if(p.created_by) main.append(el("div","byline","Added by "+p.created_by));
      const reacts=el("div","reacts");
      for(const [val,emoji,cls,label,n,names] of [[1,"👍","up","Thumbs up",t.up,t.upNames],[-1,"👎","dn","Thumbs down",t.down,t.downNames]]){
        const r=el("button","react "+cls); r.type="button";
        r.append(el("span","",emoji)); if(n) r.append(el("span","vc",String(n)));
        const on=t.mine===val;
        r.setAttribute("aria-pressed",on?"true":"false");
        r.setAttribute("aria-label",label+" for "+p.name+(n?" ("+n+": "+names.join(", ")+")":""));
        r.title=n ? label+": "+names.join(", ") : label;
        r.dataset.focusKey="vote:"+p.id+":"+val;
        r.onclick=()=>castVote(p, on?0:val);
        reacts.append(r);
      }
      top.append(main,reacts);
      row.append(top);
      if(editing && editing.id===p.id) row.append(descEditor(p));
      const pc=comments.filter(c=>c.place_id===p.id);
      if(openThreads.has(p.id)) row.append(T.thread({ key:"p:"+p.id, comments:pc, target:{ place_id:p.id }, label:p.name, onChange:()=>load(true) }));
      const act=el("div","item-actions");
      const a=el("a","link","Open in Google Maps"); a.href=mapsUrl(p); a.target="_blank"; a.rel="noopener";
      const cm=el("button","link cmt-toggle", openThreads.has(p.id) ? "Hide comments" : pc.length ? "💬 "+pc.length+(pc.length===1?" comment":" comments") : "Comment");
      cm.type="button"; cm.setAttribute("aria-expanded", openThreads.has(p.id)?"true":"false");
      cm.dataset.focusKey="cmt:"+p.id;
      cm.onclick=()=>toggleThread(p.id);
      const more=el("button","link","More"); more.type="button";
      more.setAttribute("aria-haspopup","menu"); more.setAttribute("aria-label","More options for "+p.name);
      more.onclick=(e)=>{ const r=more.getBoundingClientRect(); openMenu(p, r.left, r.bottom+4, e.detail===0, more); };
      act.append(a,cm,more);
      row.append(act);
      T.contextMenuFor(row, ()=>menuFor(p), ".desc-editor, .thread, input, textarea");
      container.append(row);
    }
    return items.length;
  }
  function toggleThread(id){
    if(openThreads.has(id)) openThreads.delete(id); else openThreads.add(id);
    render();
    if(openThreads.has(id)){ const t=document.querySelector('[data-focus-key="thread:p:'+id+'"]'); if(t) t.focus(); }
  }
  function render(){ T.preserveFocus(renderAll); if(view==="map") drawMap(); }

  // ---------- list / map view ----------
  let view="list", home=null, placesMapObj=null, mapSig="";
  try{ if(localStorage.getItem("places-view")==="map") view="map"; }catch(e){}
  function setView(v){
    view=v;
    try{ localStorage.setItem("places-view",v); }catch(e){}
    $("viewList").setAttribute("aria-pressed", v==="list"?"true":"false");
    $("viewMap").setAttribute("aria-pressed", v==="map"?"true":"false");
    document.querySelector(".lists").style.display = v==="map" ? "none" : "";
    $("otherWrap").style.display = v==="map" ? "none" : "";
    $("mapWrap").hidden = v!=="map";
    if(v==="map") drawMap();
  }
  function drawMap(){
    if(typeof L==="undefined") return;
    const sig=JSON.stringify(places.map(p=>[p.id,p.category,p.lat,p.lng]))+(home?home.lat:"");
    if(placesMapObj && sig===mapSig){ placesMapObj.invalidateSize(); return; }   // nothing moved: keep the user's pan/zoom
    if(placesMapObj){ placesMapObj.remove(); placesMapObj=null; }
    mapSig=sig;
    placesMapObj=TripMaps.placesMap($("placesMap"), { places, home });
  }
  $("viewList").addEventListener("click",()=>setView("list"));
  $("viewMap").addEventListener("click",()=>setView("map"));
  // ---------- holiday events ----------
  for(const id of ["holiday","nerd"]){
    try{ if(localStorage.getItem(id+"-open")!=="0") $(id).open=true; }catch(e){}
    $(id).addEventListener("toggle",()=>{ try{ localStorage.setItem(id+"-open",$(id).open?"1":"0"); }catch(e){} });
  }
  function renderHoliday(){ renderPack("holiday", $("holList"), $("holSub"), $("holDone"), "seasonal idea"); renderPack("nerd", $("nerdList"), $("nerdSub"), $("nerdDone"), "nerd-culture spot"); }
  function renderPack(pack, list, sub, done, noun){
    list.replaceChildren();
    const during=events.filter(e=>(e.pack||"holiday")===pack && e.ends>=TRIP_START && e.starts<=TRIP_END);
    const added=during.filter(ev=>places.some(p=>p.event_id===ev.id));
    const fresh=during.filter(ev=>!added.includes(ev));   // only show ideas that aren't on the list yet
    sub.textContent = fresh.length ? fresh.length+" more "+noun+(fresh.length>1?"s":"")+" for your trip" : "You've added every pick";
    done.replaceChildren();
    if(added.length){ done.append(el("b","","✓ On your list: "), added.map(e=>e.name).join(" · ")); }
    if(!fresh.length) list.append(el("div","hol-tip","Nothing left to suggest. Everything here is already on your list."));
    for(const ev of fresh){
      const card=el("div","hol");
      const nm=el("div","hol-name"); nm.append(bullet(normCat(ev.category)), el("span","",ev.name)); card.append(nm);
      const from=ev.starts>TRIP_START?ev.starts:TRIP_START, to=ev.ends<TRIP_END?ev.ends:TRIP_END;
      const partial = ev.starts>TRIP_START || ev.ends<TRIP_END;
      const WD=["Sundays","Mondays","Tuesdays","Wednesdays","Thursdays","Fridays","Saturdays"];
      const only = Array.isArray(ev.weekdays) && ev.weekdays.length ? ev.weekdays.map(d=>WD[d]).join(" & ")+" only · " : "";
      const span = ev.starts===ev.ends ? shortDate(ev.starts)+" only" : only+(partial ? "During your trip: "+shortDate(from)+" – "+shortDate(to) : (pack==="holiday" ? "Runs your whole trip" : (ev.near||"")));
      if(span) card.append(el("div","hol-dates"+(partial?" short":""), span));
      const tags=el("div","hol-tags");
      if(pack==="holiday") tags.append(el("span","hol-tag"+(ev.confirmed?" ok":""), ev.confirmed ? "2026 dates confirmed" : "Usual dates · confirm closer to the trip"));
      if(ev.needs_booking) tags.append(el("span","hol-tag","🎟 Tickets / reservation"));
      if(ev.outdoor) tags.append(el("span","hol-tag","Outdoors"));
      card.append(tags);
      if(ev.blurb) card.append(el("div","hol-blurb",ev.blurb));
      if(ev.tip) card.append(el("div","hol-tip",ev.tip));
      const act=el("div","hol-act");
      const add=el("button","btn btn-primary btn-sm","Add to our list"); add.type="button";
      add.onclick=()=>addEvent(ev, add);
      act.append(add);
      if(ev.url){ const a=el("a","link","Details"); a.href=ev.url; a.target="_blank"; a.rel="noopener"; act.append(a); }
      card.append(act);
      list.append(card);
    }
  }
  async function addEvent(ev, btn){
    btn.disabled=true; btn.textContent="Adding…";
    let match=null;
    try{
      const { data } = await sb.functions.invoke("place-search",{ body:{ query:ev.query } });
      match = data && data.matches && data.matches[0] || null;
    }catch(e){}
    const existing = match && places.find(p=>p.google_place_id && p.google_place_id===match.google_place_id);
    if(existing){
      const prev={ event_id:existing.event_id??null, needs_booking:!!existing.needs_booking };
      const upd={ event_id:ev.id, needs_booking: prev.needs_booking || ev.needs_booking, ...T.by() };
      const { error } = await sb.from("places").update(upd).eq("id", existing.id);
      if(error){ btn.disabled=false; btn.textContent="Add to our list"; T.toast("Couldn't add that."); return; }
      Object.assign(existing, upd); render();
      T.toast(existing.name+" was already on the list, so it now carries the "+ev.name+" dates.", async()=>{
        T.ok(await sb.from("places").update({ ...prev, ...T.by() }).eq("id", existing.id)); Object.assign(existing, prev); render();
      });
      return;
    }
    const base = match || { name:ev.name };
    // Keep the event's own name ("Holiday Nostalgia Train", not the station Google finds); Google supplies address, hours and map pin.
    const ok = await addPlace({ ...base, name: ev.name, category:ev.category, event_id:ev.id, needs_booking:ev.needs_booking, setting: ev.outdoor ? "outdoor" : "" });
    if(!ok){ btn.disabled=false; btn.textContent="Add to our list"; }
  }

  function renderAll(){
    renderHoliday();
    renderList("attraction",$("listAttr"),$("countAttr"));
    renderList("restaurant",$("listFood"),$("countFood"));
    renderList("location",$("listLoc"),$("countLoc"));
    renderList("shopping",$("listShop"),$("countShop"));
    $("otherWrap").hidden = renderList("other",$("listOther"),$("countOther"))===0;
  }

  // ---------- lookup ----------
  function showCandidates(query, matches, manualName){
    if(manualName===undefined) manualName=query;
    const box=$("candList"); box.replaceChildren();
    $("results").hidden=false;
    $("resultsTitle").textContent = matches.length ? "Pick the right one" : "No match found";
    for(const m of matches){
      const cat=normCat(m.category);
      const row=el("div","cand");
      row.append(bullet(cat));
      const body=el("div","cand-body");
      body.append(el("div","cand-name",m.name));
      const bits=[m.type,ratingText(m),m.address].filter(Boolean);
      if(bits.length) body.append(el("div","meta",bits.join(" · ")));
      appendSummary(body,m);
      if(m.closed) body.append(el("div","warn","Permanently closed"));
      else if(m.temporarily_closed) body.append(el("div","warn","Temporarily closed"));
      row.append(body);
      const add=el("button","btn btn-primary","Add"); add.type="button";
      add.onclick=async()=>{ add.disabled=true; if(await addPlace(m)){ $("results").hidden=true; $("q").value=""; $("q").focus(); } else add.disabled=false; };
      row.append(add);
      box.append(row);
    }
    const manual=el("div","cand");
    const mb=el("div","cand-body");
    manual.append(mb);
    if(!manualName){
      mb.append(el("div","meta","Couldn't read that link. In Google Maps, open the place and use Share → Copy link, or type the name instead."));
    }else{
      mb.append(el("div","meta",'Not it? Add "'+manualName+'" yourself:'));
      for(const c of ["attraction","restaurant","location","shopping"]){
        const b=el("button","btn btn-ghost","As "+c); b.type="button";
        b.onclick=async()=>{ if(await addPlace({name:manualName,category:c})){ $("results").hidden=true; $("q").value=""; } };
        manual.append(b);
      }
    }
    box.append(manual);
  }

  $("searchForm").addEventListener("submit", async (ev)=>{
    ev.preventDefault();
    const q=$("q").value.trim(); if(!q) return;
    const link=isLink(q);
    const btn=$("lookBtn"); btn.disabled=true; setStatus(link ? "Reading that Google Maps link…" : "Looking up "+q+"…");
    try{
      const { data, error } = await sb.functions.invoke("place-search", { body:{ query:q } });
      if(error){
        let code="";
        try{ code=(await error.context.json()).error; }catch(e){}
        setStatus(code==="missing_key" ? "Lookups aren't set up yet (Google API key missing). You can still add places by hand."
                : code==="daily_cap" ? "Today's lookup limit is used up (it resets at midnight UTC). Add it by hand for now."
                : "The lookup didn't go through. Try again or add it by hand.");
        showCandidates(q,[], link ? "" : q);
        return;
      }
      const matches=(data&&data.matches)||[];
      const manualName = link ? ((data.link&&data.link.name)||"") : q;
      showCandidates(q,matches,manualName);
      setStatus(matches.length ? "" : link ? "Couldn't find a place for that link." : "Google Maps didn't find that. Check the spelling or add it by hand.");
    }finally{ btn.disabled=false; }
  });

  // ---------- live updates ----------
  let reloadTimer=null;
  const kick=()=>{ clearTimeout(reloadTimer); reloadTimer=setTimeout(()=>load(),250); };
  sb.channel("places-live")
    .on("postgres_changes",{ event:"*", schema:"public", table:"places" },kick)
    .on("postgres_changes",{ event:"*", schema:"public", table:"votes" },kick)
    .on("postgres_changes",{ event:"*", schema:"public", table:"comments" },kick)
    .subscribe();

  $("trashBtn").addEventListener("click",()=>T.openTrash({
    load: async()=>{
      const { data, error } = await sb.from("places").select("id,name,category,neighborhood,deleted_at,updated_by").not("deleted_at","is",null).order("deleted_at",{ascending:false});
      if(error) throw error;
      return data.map(r=>({ ...r, sub:[CATS[normCat(r.category)].label, r.neighborhood].filter(Boolean).join(" · "), by:r.updated_by }));
    },
    restore: async(r)=>{ T.ok(await sb.from("places").update({ deleted_at:null, ...T.by() }).eq("id",r.id)); await load(true); },
    purge: async(r)=>{ T.ok(await sb.from("places").delete().eq("id",r.id)); }
  }));

  T.onOnline(()=>load(true));   // catch up after being offline
  load().then(()=>{ T.maybeAskName(); setView(view); });
