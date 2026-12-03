// Itinerary page: a shared day-by-day schedule built from the places list.
import { createClient } from "@supabase/supabase-js";
import "../styles/base.css";
import "../styles/shared.css";
import "../styles/itinerary.css";
import { SUPABASE_URL, SUPABASE_ANON_KEY, TRIP_START, TRIP_END, CATS, CAT_LABEL, CAT_ORDER } from "../config.js";
import { MEALS, PARTS, SLOT, HOLIDAYS, eff, whenText, tripDays, todayNY, hhmm, fmtTime, fmtDay, addDays, fmtDur, fmtUSD } from "../lib/time.js";
import { hoursCheck, eventCheck, checkLabel } from "../lib/hours.js";
import { fmtMi, walkMin, placeLatLng, stopLL, dayTravel, nearest } from "../lib/travel.js";
import { sortDay, chronoPosition, overlapsIn, outOfOrder, itemCost, costText, daySummary, packedReasons, rainSwap } from "../lib/schedule.js";
import { buildICS, googleCalUrl } from "../lib/ics.js";
import { TripShared } from "../shared.js";
import { TripMaps } from "../maps.js";

  const BORO_ORDER = { Manhattan:0, Brooklyn:1, Queens:2, Bronx:3, "Staten Island":4 };
  let collapsed = new Set();
  let catSel = new Set();   // empty = all categories
  try{ catSel = new Set(JSON.parse(localStorage.getItem("itin-cat-filter")||"[]")); }catch(e){}
  function poolCat(p){ return CAT_LABEL[p.category] ? p.category : "other"; }
  try{ collapsed = new Set(JSON.parse(localStorage.getItem("itin-collapsed-areas")||"[]")); }catch(e){}
  // Hand-verified "open on <day>" checks: key place_id|day
  let checks = new Map();
  function checkFor(placeId, day){ return placeId ? checks.get(placeId+"|"+day) || null : null; }
  function sumCtx(placeById){ return { placeById, party, eventsById, checkFor }; }
  function homeUrl(){ return location.origin+location.pathname.replace(/[^/]*$/,""); }
  const $ = id => document.getElementById(id);
  const statusEl = $("status");
  let places = [], items = [], votes = [], comments = [];
  let tally = ()=>({ up:0, down:0, upNames:[], downNames:[], mine:0, legacy:false });
  const openThreads = new Set();
  // Which editor is open survives live re-renders: {key, draft}
  // key: "new:<placeId>" | "edit:<itemId>" | "custom"
  let open = null;
  let lastDay = "";
  const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const T = TripShared(sb);
  function score(p){ const t=tally(p.id); return t.up-t.down; }

  try{ $("hideScheduled").checked = localStorage.getItem("itin-hide-scheduled")==="1"; }catch(e){}
  $("hideScheduled").addEventListener("change", e=>{ try{ localStorage.setItem("itin-hide-scheduled", e.target.checked?"1":"0"); }catch(_){} renderPool(); });

  // ---------- helpers ----------
  function el(tag, cls, text){ const e=document.createElement(tag); if(cls) e.className=cls; if(text!=null) e.textContent=text; return e; }
  function bullet(cat){ const c=CATS[cat]||CATS.other; const b=el("span","bullet "+c.cls,c.letter); b.setAttribute("aria-hidden","true"); return b; }
  function setStatus(t){ statusEl.textContent=t||""; }
  function mapsUrl(p){
    if(p.maps_url) return p.maps_url;
    return "https://www.google.com/maps/search/?api=1&query="+encodeURIComponent([p.name,p.address||p.neighborhood,"New York"].filter(Boolean).join(", "));
  }
  function defaultDay(){ return lastDay || TRIP_START; }
  function errMsg(error){
    if(/full/i.test(error.message||"")) return "The schedule is full. Remove some items first.";
    if(error.code==="23514") return "End time has to be after the start time.";
    return "That didn't save. Try again.";
  }

  // ---------- data ----------
  async function load(force){
    const [pr, sr, vr, cr, hr, rr, er, kr] = await Promise.all([
      sb.from("places").select("id,name,category,type,neighborhood,area,borough,lat,lng,address,maps_url,google_place_id,hours,hours_text,hours_current,hours_checked_at,needs_booking,event_id,setting").is("deleted_at",null).order("created_at"),
      sb.from("schedule_items").select("*").is("deleted_at",null).order("day").order("position").order("start_time",{nullsFirst:true}).order("created_at"),
      sb.from("votes").select("place_id,voter_id,voter_name,value"),
      sb.from("comments").select("*").not("schedule_item_id","is",null),
      sb.from("trip_settings").select("key,value").in("key",["home","party"]),
      sb.from("day_routes").select("*"),
      sb.from("seasonal_events").select("*"),
      sb.from("place_checks").select("*")
    ]);
    if(pr.error || sr.error){ setStatus("Couldn't load everything. Refresh to try again."); return; }
    places = pr.data; items = sr.data; votes = vr.data||[]; comments = cr.data||[];
    const settings=new Map((hr && hr.data || []).map(r=>[r.key, r.value]));
    home = settings.get("home") || null;
    party = settings.get("party") && Number.isInteger(settings.get("party").size) ? settings.get("party").size : null;
    eventsById = new Map((er && er.data || []).map(e=>[e.id, e]));
    dayRoutes = new Map((rr && rr.data || []).map(r=>[r.day, r]));
    checks = new Map((kr && kr.data || []).map(c=>[c.place_id+"|"+c.day, c]));
    tally = T.tally(votes);
    // Don't yank an editor or comment box out from under someone mid-typing; redraw when they're done.
    if(drag || (!force && T.busyTyping())){ deferred=true; return; }
    if(open && open.key.startsWith("edit:") && !items.some(i=>"edit:"+i.id===open.key)) open=null;
    if(open && open.key.startsWith("new:") && !places.some(p=>"new:"+p.id===open.key)) open=null;
    render();
  }
  let timer=null, deferred=false;
  document.addEventListener("focusout",()=>{ setTimeout(()=>{ if(deferred && !drag && !T.busyTyping()){ deferred=false; render(); } },0); });
  const reload=()=>{ clearTimeout(timer); timer=setTimeout(()=>load(),250); };
  sb.channel("itinerary-live")
    .on("postgres_changes",{event:"*",schema:"public",table:"schedule_items"},reload)
    .on("postgres_changes",{event:"*",schema:"public",table:"places"},reload)
    .on("postgres_changes",{event:"*",schema:"public",table:"votes"},reload)
    .on("postgres_changes",{event:"*",schema:"public",table:"comments"},reload)
    .on("postgres_changes",{event:"*",schema:"public",table:"day_routes"},reload)
    .on("postgres_changes",{event:"*",schema:"public",table:"trip_settings"},reload)
    .on("postgres_changes",{event:"*",schema:"public",table:"place_checks"},reload)
    .subscribe();

  // ---------- editor ----------
  function editor({key, title, withName, initial, saveLabel, onSave, meals}){
    if(!open || open.key!==key || !open.draft) open={key, fresh:open&&open.key===key&&open.fresh, draft:Object.assign({name:"",day:defaultDay(),when:"",start:"",end:"",note:""}, initial)};
    const d=open.draft;
    const box=el("div","editor");
    box.setAttribute("role","group"); box.setAttribute("aria-label",title);
    function field(label, type, prop, cls, attrs){
      const l=el("label",cls||""); l.append(label);
      const i=el("input"); i.type=type; i.value=d[prop]||"";
      Object.assign(i, attrs||{});
      i.addEventListener("input",()=>{ d[prop]=i.value; });
      l.append(i); return [l,i];
    }
    let nameInput=null;
    if(withName){ const [l,i]=field("What","text","name","",{maxLength:200,placeholder:"e.g. Flight lands at JFK"}); nameInput=i; box.append(l); }
    const row=el("div","row two");
    const [dl,di]=field("Day","date","day","f-day",{required:true});
    const wl=el("label",""); wl.append("When");
    const ws=el("select");
    const opt=(v,l)=>{ const o=el("option","",l); o.value=v; return o; };
    ws.append(opt("","Anytime"), opt("exact","Exact time…"));
    // Meals for restaurants (or a slot that's already set), parts of day for everything.
    const showMeals = meals || MEALS.some(m=>m[0]===d.when);
    if(showMeals){ const g=el("optgroup"); g.label="Meal"; for(const [v,l] of MEALS) g.append(opt(v,l)); ws.append(g); }
    const g2=el("optgroup"); g2.label="Part of day"; for(const [v,l] of PARTS) g2.append(opt(v,l)); ws.append(g2);
    ws.value=d.when;
    wl.append(ws);
    row.append(dl,wl); box.append(row);
    const trow=el("div","row two");
    const [sl,si]=field("Start","time","start","",{step:300});
    const [eL,ei]=field("End (optional)","time","end","",{step:300});
    trow.append(sl,eL); trow.hidden=d.when!=="exact"; box.append(trow);
    ws.addEventListener("change",()=>{
      d.when=ws.value;
      trow.hidden=d.when!=="exact";
      if(d.when!=="exact"){ d.start=""; d.end=""; si.value=""; ei.value=""; }
      else setTimeout(()=>si.focus(),0);
    });
    const [nl]=field("Note (optional)","text","note","",{maxLength:300,placeholder:"Reservation for 4, bring tickets…"});
    box.append(nl);
    const err=el("div","err"); err.setAttribute("role","alert"); box.append(err);
    const btns=el("div","btns");
    const save=el("button","btn btn-primary",saveLabel); save.type="button";
    const cancel=el("button","btn btn-ghost","Cancel"); cancel.type="button";
    cancel.onclick=()=>{ open=null; render(); };
    save.onclick=async()=>{
      err.textContent="";
      if(withName && !d.name.trim()){ err.textContent="Give it a name."; nameInput.focus(); return; }
      if(!d.day){ err.textContent="Pick a day."; di.focus(); return; }
      const exact=d.when==="exact";
      if(exact && !d.start){ err.textContent="Add a start time, or pick another option under When."; si.focus(); return; }
      if(exact && d.end && d.end<=d.start){ err.textContent="End time has to be after the start time."; return; }
      save.disabled=true;
      const ok = await onSave({ name:d.name.trim(), day:d.day,
        start_time: exact ? d.start : null, end_time: exact && d.end ? d.end : null,
        slot: exact ? "" : (d.when||""), note:d.note.trim() });
      save.disabled=false;
      if(ok===true){ lastDay=d.day; open=null; await load(); }
      else if(ok) err.textContent=ok;
    };
    btns.append(save,cancel); box.append(btns);
    if(open.fresh){ open.fresh=false; setTimeout(()=>{ (nameInput||di).focus(); box.scrollIntoView({block:"nearest"}); },0); }
    return box;
  }

  // ---------- ordering ----------
  function dayItems(day, excludeId){ return items.filter(i=>i.day===day && i.id!==excludeId); }
  // Renumber a day to match the given order; writes only rows that changed.
  async function applyOrder(day, ids){
    const ups=[], prev=[];
    ids.forEach((id,i)=>{
      const it=items.find(x=>x.id===id); if(!it) return;
      if(it.day!==day || it.position!==i+1){ prev.push({ id:it.id, day:it.day, position:it.position }); it.day=day; it.position=i+1; ups.push(it); }
    });
    render();
    if(!ups.length) return prev;
    const res=await Promise.all(ups.map(it=>sb.from("schedule_items").update({ day:it.day, position:it.position, ...T.by() }).eq("id",it.id)));
    if(res.some(r=>r.error)){ setStatus("Couldn't save the new order. Reloading."); await load(true); return null; }
    return prev;   // what to put back for Undo
  }
  async function restoreOrder(prev){
    const res=await Promise.all(prev.map(p=>sb.from("schedule_items").update({ day:p.day, position:p.position, ...T.by() }).eq("id",p.id)));
    const bad=res.find(r=>r.error); if(bad) throw bad.error;
    for(const p of prev){ const it=items.find(x=>x.id===p.id); if(it){ it.day=p.day; it.position=p.position; } }
    render();
  }
  function placeRec(p){
    return { place_id:p.id, name:p.name, category:["attraction","restaurant","location","shopping"].includes(p.category)?p.category:"other",
      neighborhood:p.neighborhood||"", address:p.address||"", maps_url:p.maps_url||null,
      booking_status: p.needs_booking ? "needed" : "" };
  }

  async function insertItem(rec){
    if(rec.position==null) rec.position=chronoPosition(dayItems(rec.day), eff(rec));
    const { data:ins, error } = await sb.from("schedule_items").insert({ ...rec, ...T.byNew() }).select("id").single();
    if(error) return errMsg(error);
    const msg="Scheduled "+rec.name+" on "+fmtDay(rec.day)+".";
    setStatus(msg);
    T.toast(msg, async()=>{ T.ok(await sb.from("schedule_items").delete().eq("id",ins.id)); await load(true); });
    return true;
  }

  // ---------- render: schedule ----------
  function renderSchedule(){
    const wrap=$("schedule"); wrap.replaceChildren();
    $("schedCount").textContent=items.length;
    const byDay=new Map(tripDays().map(d=>[d,[]]));
    for(const it of items){ if(!byDay.has(it.day)) byDay.set(it.day,[]); byDay.get(it.day).push(it); }
    const placeById=new Map(places.map(p=>[p.id,p]));
    const sums=new Map([...byDay].map(([d,l])=>[d,daySummary(l, sumCtx(placeById))]));
    wrap.append(renderStrip(byDay, sums));
    for(const day of [...byDay.keys()].sort()){
      const list=sortDay(byDay.get(day));
      const sec=el("section","day"+(list.length?"":" is-empty")); sec.id="day-"+day;
      const head=el("div","day-head");
      head.append(el("h3","",fmtDay(day)));
      if(list.length) head.append(el("span","",list.length+(list.length===1?" item":" items")));
      const w=wxFor(day);
      if(w){ const b=el("span","wx"+(w.kind==="forecast"?" fc":""), wxText(w)); b.title=wxTitle(w); head.append(b); }
      if(day<TRIP_START || day>TRIP_END) head.append(el("span","outside","Outside trip dates"));
      sec.append(head);
      const dl=el("div","day-list"); dl.dataset.day=day;
      if(!list.length){ dl.append(el("div","empty-note","Nothing planned yet")); sec.append(dl); wrap.append(sec); continue; }
      const byId=new Map(places.map(p=>[p.id,p]));
      const dayAreas=[...new Set(list.map(i=>byId.get(i.place_id)&&byId.get(i.place_id).area).filter(Boolean))];
      if(dayAreas.length) sec.append(el("span","day-areas",(dayAreas.length===1?"Area: ":"Areas: ")+dayAreas.join(" → ")));
      const sm=sums.get(day), chips=el("div","day-chips");
      for(const [c,lbl] of [["attraction","sight"],["restaurant","food stop"],["location","spot"],["shopping","shop"],["other","other"]]){
        const n=sm.counts[c]||0; if(n) chips.append(el("span","dchip",n+" "+lbl+(n>1&&c!=="other"?"s":"")));
      }
      if(!sm.lunch) chips.append(el("span","dchip warn","No lunch yet"));
      if(!sm.dinner) chips.append(el("span","dchip warn","No dinner yet"));
      if(sm.hoursIssues) chips.append(el("span","dchip warn",sm.hoursIssues+" hours "+(sm.hoursIssues===1?"conflict":"conflicts")));
      const trip=dayTravel(day, list, placeById, homeLL(), dayRoutes.get(day));
      if(trip.legs.length) chips.append(el("span","dchip","🚇 "+(trip.exact?"":"~")+fmtDur(trip.total)+" getting around"));
      if(sm.costN) chips.append(el("span","dchip","💵 "+fmtUSD(sm.pp)+(sm.ppPartial?"+":"")+" per person"));
      if(sm.toBook) chips.append(el("span","dchip warn","🎟 "+sm.toBook+" to book"));
      if(sm.eventIssues) chips.append(el("span","dchip warn","🎄 "+sm.eventIssues+" not running that day"));
      const wd=wxFor(day);
      if(wd && wd.kind==="forecast" && wd.wet && sm.outdoor) chips.append(el("span","dchip warn",(wd.snow>=0.4?"🌨 Snow":"🌧 Rain")+" likely · "+sm.outdoor+" outdoor stop"+(sm.outdoor>1?"s":"")));
      const packed=packedReasons(sm, trip);
      if(packed.length){ const pc=el("span","dchip warn","⚠️ Packed day: "+packed.join(", ")); pc.title="A lot for one day. Fixed start times can't slide if you run late, and walking adds up."; chips.append(pc); }
      if(HOLIDAYS[day] && sm.unverifiedHoliday){ const hc=el("span","dchip warn","🕒 "+sm.unverifiedHoliday+" not verified for "+HOLIDAYS[day]); hc.title="Holiday hours differ. Right-click a stop → Verify hours for that day."; chips.append(hc); }
      sec.append(chips);
      // Rain plan: offer to swap the whole day with a drier one.
      if(wd && wd.kind==="forecast" && wd.wet && sm.outdoor){
        const allDays=[...byDay].map(([d,l])=>({ day:d, sum:sums.get(d), wx:wxFor(d), list:l }));
        const sw=rainSwap({ day, sum:sm, wx:wd, list }, allDays);
        if(sw){
          const row=el("div","rain-plan");
          const other=sums.get(sw.with);
          row.append(el("span","",(wd.snow>=0.4?"🌨":"🌧")+" Rain plan: "+fmtDay(sw.with)+" looks drier ("+sw.dryPop+"% chance)"+(other.n?" and has "+other.n+" stop"+(other.n>1?"s":"")+(other.outdoor?"":" (all indoors)"):" and is empty")+"."));
          const b=el("button","link","Swap the two days"); b.type="button"; b.dataset.focusKey="swap:"+day;
          b.onclick=()=>swapDays(day, sw.with, sw.locks);
          row.append(b);
          sec.append(row);
        }
      }
      sec.append(dayTools(day, trip, list));
      if(trip.legs.length && openMaps.has(day)){ const mc=el("div","day-map"); mc.id="map-"+day; sec.append(mc); pendingMaps.push([day, mc, trip]); }
      const overlaps=overlapsIn(list);
      const ooo=outOfOrder(list);
      if(ooo.size){
        const st=el("button","link sort-time","Sort by time"); st.type="button";
        st.onclick=()=>sortByTime(day);
        head.append(st);
      }
      sec.append(dl);
      const legBefore=new Map(trip.legs.filter(l=>l.toId).map(l=>[l.toId,l]));
      const legAfter=trip.legs.find(l=>l.toHome);
      const lastLocated=[...list].reverse().find(i=>stopLL(i,placeById));
      for(const it of list){
        if(legBefore.has(it.id)) dl.append(legRow(legBefore.get(it.id)));
        const row=el("div","entry"); row.dataset.id=it.id;
        const h=el("button","handle","⠿"); h.type="button"; h.title="Drag to move"; h.dataset.focusKey="h:"+it.id;
        h.setAttribute("aria-label","Move "+it.name+". Drag, or use the up and down arrow keys.");
        h.addEventListener("pointerdown",e=>startDrag(e,{ kind:"item", id:it.id, label:it.name, cat:it.category, src:row }));
        h.addEventListener("keydown",e=>keyMove(e,it));
        const t=el("div","time"+(it.start_time?"":it.slot?" slot":" anytime"), whenText(it));
        const body=el("div");
        const nm=el("div","entry-name"); nm.append(bullet(it.category), el("span","",it.name));
        body.append(nm);
        if(it.neighborhood||it.address) body.append(el("div","meta",[it.neighborhood,it.address].filter(Boolean).join(" · ")));
        if(it.note) body.append(el("div","note",it.note));
        if(overlaps.has(it.id)) body.append(el("div","warn","Overlaps with "+overlaps.get(it.id)));
        if(ooo.has(it.id)) body.append(el("div","warn","Earlier than something above it"));
        const hc=hoursCheck(it, placeById.get(it.place_id), checkFor(it.place_id, it.day));
        if(hc){
          if(hc.warn) body.append(el("div","warn","🕒 "+hc.warn+(hc.label?" · "+hc.label:"")));
          else if(hc.label) body.append(el("div","hours"+(hc.verified?" verified":""),(hc.verified?"✓ ":"🕒 ")+hc.label));
          if(hc.soft) body.append(el("div","soft",hc.soft));
        }
        const ec=eventCheck(it, placeById.get(it.place_id), eventsById);
        if(ec){ if(ec.warn) body.append(el("div","warn","🎄 "+ec.warn)); else body.append(el("div","evt","🎄 "+ec.info)); }
        if(it.booking_status==="needed") body.append(el("div","book need","🎟 Needs booking"));
        else if(it.booking_status==="booked"){
          const b=el("div","book ok","✓ Booked"+(it.confirmation?" · #"+it.confirmation:""));
          if(it.booking_url){ const a=el("a","link","Reservation"); a.href=it.booking_url; a.target="_blank"; a.rel="noopener"; b.append(a); }
          body.append(b);
        }
        if(it.cost!=null) body.append(el("div","cost","💵 "+costText(it, party)));
        const key="edit:"+it.id;
        if(open && open.key===key){
          body.append(editor({ key, title:"Edit "+it.name, withName:false, saveLabel:"Save",
            meals: it.category==="restaurant" || it.category==="other",
            initial:{ day:it.day, when: it.start_time ? "exact" : (it.slot||""), start:hhmm(it.start_time), end:hhmm(it.end_time), note:it.note||"" },
            onSave:async(v)=>{
              const prevVals={ day:it.day, start_time:it.start_time, end_time:it.end_time, slot:it.slot||"", note:it.note||"", position:it.position };
              const upd={ day:v.day, start_time:v.start_time, end_time:v.end_time, slot:v.slot, note:v.note, ...T.by() };
              const oldT=eff(it), newT=eff({ start_time: v.start_time ? v.start_time+":00" : null, slot:v.slot });
              if(v.day!==it.day || newT!==oldT) upd.position=chronoPosition(dayItems(v.day, it.id), newT);
              const { error } = await sb.from("schedule_items").update(upd).eq("id",it.id);
              if(error) return errMsg(error);
              setStatus("Updated "+it.name+".");
              T.toast("Updated "+it.name+".", async()=>{ T.ok(await sb.from("schedule_items").update({ ...prevVals, ...T.by() }).eq("id",it.id)); await load(true); });
              return true;
            }}));
        }else if(open && open.key==="book:"+it.id){
          body.append(bookingEditor(it));
        }else if(open && open.key==="check:"+it.id){
          body.append(checkEditor(it));
        }else{
          const removeItem=async()=>{
            const { error } = await sb.from("schedule_items").update({ deleted_at:new Date().toISOString(), ...T.by() }).eq("id",it.id);
            if(error){ setStatus("Couldn't remove that."); return; }
            items=items.filter(x=>x.id!==it.id); render();
            const msg="Removed "+it.name+" from "+fmtDay(it.day)+".";
            setStatus(msg);
            T.toast(msg, async()=>{ T.ok(await sb.from("schedule_items").update({ deleted_at:null, ...T.by() }).eq("id",it.id)); await load(true); });
          };
          const ic=comments.filter(c=>c.schedule_item_id===it.id);
          const menuFor=()=>({ title:it.name, items:[
            { label:"Change time…", fn:()=>openEditor(key) },
            { label: it.booking_status||it.cost!=null ? "Booking & cost…" : "Add booking or cost…", fn:()=>openEditor("book:"+it.id) },
            ...(it.booking_status==="needed" ? [{ label:"Mark as booked", fn:()=>quickBooked(it) }] : []),
            ...(it.place_id ? [{ label: checkFor(it.place_id,it.day) ? "Verified hours…" : "Verify hours for "+(HOLIDAYS[it.day]||"this day")+"…", fn:()=>openEditor("check:"+it.id) }] : []),
            { label: openThreads.has(it.id) ? "Hide comments" : ic.length ? "Comments ("+ic.length+")" : "Add a comment", fn:()=>toggleThread(it.id) },
            { label:"Open in Google Maps", fn:()=>window.open(mapsUrl(it),"_blank","noopener") },
            { label:"Add to Google Calendar", fn:()=>window.open(googleCalUrl(it, party, homeUrl()),"_blank","noopener") },
            "-",
            { label:"Remove", danger:true, fn:removeItem }
          ]});
          const act=el("div","actions");
          if(ic.length && !openThreads.has(it.id)){
            const cm=el("button","link cmt-toggle","💬 "+ic.length); cm.type="button";
            cm.setAttribute("aria-label","Show "+ic.length+" comment"+(ic.length>1?"s":"")+" on "+it.name); cm.dataset.focusKey="cmt:"+it.id;
            cm.onclick=()=>toggleThread(it.id);
            act.append(cm);
          }
          const more=el("button","link more-btn","More"); more.type="button";
          more.setAttribute("aria-haspopup","menu"); more.setAttribute("aria-label","More options for "+it.name); more.dataset.focusKey="more:"+it.id;
          more.onclick=(e)=>{ const r=more.getBoundingClientRect(); T.openMenu({ ...menuFor(), x:r.left, y:r.bottom+4, focusFirst:e.detail===0, returnTo:more }); };
          act.append(more); body.append(act);
          T.contextMenuFor(row, menuFor, ".editor, .thread, input, textarea, select");
          if(openThreads.has(it.id)){
            const th=T.thread({ key:"s:"+it.id, comments:ic, target:{ schedule_item_id:it.id }, label:it.name, onChange:()=>load(true) });
            const hide=el("button","link cmt-hide","Hide comments"); hide.type="button"; hide.onclick=()=>toggleThread(it.id);
            th.append(hide); body.append(th);
          }
          if(it.created_by) body.append(el("div","byline","Added by "+it.created_by));
        }
        row.append(h,t,body); dl.append(row);
        if(legAfter && lastLocated && it.id===lastLocated.id) dl.append(legRow(legAfter));
      }
      wrap.append(sec);
    }
    // Maps need their containers in the page before they can draw.
    for(const [day, mc, trip] of pendingMaps.splice(0)) TripMaps.dayMap(mc, { day, trip, home, savedView: mapViews.get(day), onView:v=>mapViews.set(day,v) });
  }

  function openEditor(key){ open={key, draft:null, fresh:true}; render(); }

  // ---------- render: pool ----------
  function renderPool(){
    const wrap=$("pool"); wrap.replaceChildren();
    const hide=$("hideScheduled").checked;
    const counts=new Map();
    for(const it of items) if(it.place_id) counts.set(it.place_id,(counts.get(it.place_id)||0)+1);
    const rank=p=>-score(p);
    const q=($("poolSearch").value||"").trim().toLowerCase();
    const base=places.filter(p=>score(p)>=0).filter(p=>!(hide && counts.get(p.id)))
      .filter(p=>!q || [p.name,p.type,p.neighborhood,p.area].some(x=>x && x.toLowerCase().includes(q)));
    renderCatFilter(base);
    renderNearOptions();
    const list=base.filter(p=>!catSel.size || catSel.has(poolCat(p)))
      .sort((a,b)=>rank(a)-rank(b) || (CAT_ORDER[a.category]??9)-(CAT_ORDER[b.category]??9) || a.name.localeCompare(b.name));
    $("poolCount").textContent=list.length;
    if(!list.length){
      wrap.append(el("div","empty", !places.length ? "Your list is empty. Add places on the Places page first."
        : q ? "Nothing matches “"+q+"”." : base.length ? "Nothing here for this filter." : "Everything's scheduled."));
      return;
    }
    if(nearDay){
      const stops=dayStops(nearDay);
      if(stops.length){
        const already=new Set(items.filter(i=>i.day===nearDay && i.place_id).map(i=>i.place_id));
        const ranked=list.filter(p=>!already.has(p.id)).map(p=>({ p, near:nearest(p,stops) })).sort((a,b)=>(a.near?a.near.mi:999)-(b.near?b.near.mi:999));
        $("poolCount").textContent=ranked.length;
        wrap.append(el("div","near-head","Closest to "+fmtDay(nearDay)+"'s plans"));
        renderPoolItems(wrap, ranked.map(r=>r.p), counts, new Map(ranked.map(r=>[r.p.id,r.near])));
        return;
      }
    }
    // Group by area (community district), ordered by borough then south to north.
    const groups=new Map();
    for(const p of list){ const k=p.area||""; if(!groups.has(k)) groups.set(k,[]); groups.get(k).push(p); }
    const avgLat=g=>{ const ls=g.map(p=>p.lat).filter(x=>typeof x==="number"); return ls.length? ls.reduce((a,b)=>a+b,0)/ls.length : 999; };
    const ordered=[...groups.entries()].sort(([ka,ga],[kb,gb])=>{
      if(!ka!==!kb) return ka?-1:1;                            // unknown area last
      const ba=BORO_ORDER[ga[0].borough]??9, bb=BORO_ORDER[gb[0].borough]??9;
      return ba-bb || avgLat(ga)-avgLat(gb);
    });
    for(const [area, group] of ordered){
      const det=el("details","area"); det.open=!collapsed.has(area);
      const sum=el("summary");
      const sched=group.filter(p=>counts.get(p.id)).length;
      sum.append(el("span","area-name",area||"Area unknown"),
        el("span","area-meta",group.length+(group.length===1?" place":" places")+(sched?" · "+sched+" scheduled":"")));
      det.append(sum);
      det.addEventListener("toggle",()=>{
        if(det.open) collapsed.delete(area); else collapsed.add(area);
        try{ localStorage.setItem("itin-collapsed-areas", JSON.stringify([...collapsed])); }catch(e){}
      });
      renderPoolItems(det, group, counts);
      wrap.append(det);
    }
  }

  function renderPoolItems(wrap, list, counts, nearMap){
    for(const p of list){
      const item=el("div","pitem");
      const row=el("div","prow");
      const ph=el("span","handle","⠿"); ph.title="Drag onto a day"; ph.setAttribute("aria-hidden","true");
      ph.addEventListener("pointerdown",e=>startDrag(e,{ kind:"place", id:p.id, label:p.name, cat:p.category, src:item }));
      row.append(ph, bullet(p.category));
      const body=el("div","pbody");
      const up=tally(p.id).up;
      const nm=el("div","pname",p.name+(score(p)>0?" 👍"+(up>1?up:""):""));
      const n=counts.get(p.id);
      if(n){
        const tg=el("button","tag sched-tag",n>1?"Scheduled ×"+n:"Scheduled"); tg.type="button";
        tg.title=n>1?"Show on the schedule (click again for the next one)":"Show on the schedule";
        tg.setAttribute("aria-label","Show "+p.name+" on the schedule");
        tg.onclick=(e)=>jumpToScheduled(p, e.detail===0);
        nm.append(tg);
      }
      body.append(nm);
      const nr=nearMap && nearMap.get(p.id);
      if(nr) body.append(el("div","dist", nr.mi<0.05 ? "Same spot as "+nr.to : fmtMi(nr.mi)+" · ~"+walkMin(nr.mi)+" min walk from "+nr.to));
      if(p.neighborhood && p.neighborhood!==p.area) body.append(el("div","meta",p.neighborhood+(nearMap&&p.area?" · "+p.area:"")));
      else if(nearMap && p.area) body.append(el("div","meta",p.area));
      row.append(body);
      const key="new:"+p.id;
      if(!(open && open.key===key)){
        const b=el("button","btn btn-primary",n?"Again":"Schedule"); b.type="button";
        b.onclick=()=>openEditor(key);
        row.append(b);
      }
      item.append(row);
      if(open && open.key===key){
        item.append(editor({ key, title:"Schedule "+p.name, withName:false, saveLabel:"Add to schedule", initial:{},
          meals: p.category==="restaurant",
          onSave:(v)=>insertItem({ ...placeRec(p), day:v.day, start_time:v.start_time, end_time:v.end_time, slot:v.slot, note:v.note }) }));
      }
      wrap.append(item);
    }
  }

  function renderCustom(){
    const slot=$("customSlot"); slot.replaceChildren();
    if(open && open.key==="custom"){
      slot.append(editor({ key:"custom", title:"Add a custom item", withName:true, saveLabel:"Add to schedule", initial:{},
        meals: true,
        onSave:(v)=>insertItem({ place_id:null, name:v.name, category:"other", neighborhood:"", address:"", maps_url:null,
          day:v.day, start_time:v.start_time, end_time:v.end_time, slot:v.slot, note:v.note }) }));
    }
  }
  $("customBtn").onclick=()=>openEditor("custom");

  // ---------- category filter chips ----------
  function renderCatFilter(base){
    const box=$("catFilter"); box.replaceChildren();
    const n={}; for(const p of base){ const c=poolCat(p); n[c]=(n[c]||0)+1; }
    // drop selections for categories that no longer have anything
    for(const c of [...catSel]) if(!n[c]) catSel.delete(c);
    const save=()=>{ try{ localStorage.setItem("itin-cat-filter", JSON.stringify([...catSel])); }catch(e){} renderPool(); };
    const all=el("button","chip all","All"); all.type="button";
    all.setAttribute("aria-pressed", catSel.size?"false":"true");
    all.onclick=()=>{ catSel.clear(); save(); };
    box.append(all);
    for(const c of ["attraction","restaurant","location","shopping","other"]){
      if(!n[c]) continue;
      const b=el("button","chip"); b.type="button"; b.dataset.cat=c;
      b.append(bullet(c), el("span","",CAT_LABEL[c]), el("span","n",String(n[c])));
      b.setAttribute("aria-pressed", catSel.has(c)?"true":"false");
      b.onclick=()=>{
        if(catSel.has(c)) catSel.delete(c); else catSel.add(c);
        if(catSel.size===Object.keys(n).length) catSel.clear();   // everything picked = All
        save();
        const again=$("catFilter").querySelector('.chip[data-cat="'+c+'"]');
        if(again) again.focus({preventScroll:true});
      };
      box.append(b);
    }
  }

  // ---------- jump from a "Scheduled" badge to the item on the schedule ----------
  const jumpNext=new Map();   // place id -> which occurrence to show next
  function waitForScrollEnd(){
    return new Promise(resolve=>{
      let done=false, last=-1, still=0;
      const finish=()=>{ if(done) return; done=true; window.removeEventListener("scrollend",finish); resolve(); };
      window.addEventListener("scrollend",finish,{once:true});
      // Fallback for browsers without scrollend: wait until the page stops moving.
      const tick=()=>{ if(done) return; const y=window.scrollY; still = y===last ? still+1 : 0; last=y; if(still>=6) finish(); else requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
      setTimeout(finish,1500);
    });
  }
  async function jumpToScheduled(p, fromKeyboard){
    if(sheetIsOpen()) closeSheet(false);
    const occ=items.filter(i=>i.place_id===p.id).sort((a,b)=>a.day<b.day?-1:a.day>b.day?1:(a.position-b.position));
    if(!occ.length) return;
    const k=(jumpNext.get(p.id)||0)%occ.length; jumpNext.set(p.id,k+1);
    const it=occ[k];
    const row=document.querySelector('.entry[data-id="'+it.id+'"]');
    if(!row) return;
    const reduce=window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const r=row.getBoundingClientRect();
    const inView=r.top>=80 && r.bottom<=window.innerHeight-40;
    if(!inView){ row.scrollIntoView({behavior:reduce?"auto":"smooth", block:"center"}); await waitForScrollEnd(); }
    const target=document.querySelector('.entry[data-id="'+it.id+'"]') || row;   // may have been redrawn meanwhile
    target.classList.remove("flash"); void target.offsetWidth; target.classList.add("flash");
    target.addEventListener("animationend",()=>target.classList.remove("flash"),{once:true});
    if(fromKeyboard){ const h=target.querySelector(".handle"); if(h) h.focus({preventScroll:true}); }
    setStatus(p.name+" is on "+fmtDay(it.day)+(it.start_time?" at "+fmtTime(it.start_time):it.slot&&SLOT[it.slot]?" ("+SLOT[it.slot].label.toLowerCase()+")":"")+(occ.length>1?" ("+(k+1)+" of "+occ.length+")":"")+".");
  }

  // ---------- drag and drop (pointer events: mouse, touch, pen) ----------
  let drag=null;
  function neighborEntry(node, dir){
    let n=node[dir];
    while(n && !(n.classList && n.classList.contains("entry") && !n.classList.contains("dragging-src"))) n=n[dir];
    return n;
  }
  function startDrag(e, info){
    if(drag || (e.pointerType==="mouse" && e.button!==0)) return;
    e.preventDefault();
    if(info.kind==="place" && sheetIsOpen()) closeSheet(false);
    const r=info.src.getBoundingClientRect();
    const ghost=el("div","drag-ghost"); ghost.append(bullet(info.cat), el("span","",info.label));
    document.body.append(ghost);
    const ph=el("div","drop-ph"); ph.style.height=Math.max(44, info.kind==="item" ? r.height-12 : 44)+"px";
    drag={ ...info, ghost, ph, x:e.clientX, y:e.clientY, placed:false, raf:0 };
    if(info.kind==="item"){
      drag.origPrev=neighborEntry(info.src,"previousElementSibling");
      drag.origNext=neighborEntry(info.src,"nextElementSibling");
      drag.origDay=info.src.parentElement.dataset.day;
      info.src.after(ph); info.src.classList.add("dragging-src"); drag.placed=true;
    }
    document.body.classList.add("is-dragging");
    moveGhost(); placePh();
    window.addEventListener("pointermove",onDragMove);
    window.addEventListener("pointerup",onDragEnd);
    window.addEventListener("pointercancel",onDragCancel);
    window.addEventListener("keydown",onDragKey);
    drag.raf=requestAnimationFrame(autoScroll);
  }
  function moveGhost(){ drag.ghost.style.left=drag.x+"px"; drag.ghost.style.top=drag.y+"px"; }
  function onDragMove(e){ if(!drag) return; drag.x=e.clientX; drag.y=e.clientY; moveGhost(); placePh(); }
  function placePh(){
    const under=document.elementFromPoint(drag.x, drag.y);
    const day=under && under.closest ? under.closest(".day") : null;
    document.querySelectorAll(".day.drop-target").forEach(d=>{ if(d!==day) d.classList.remove("drop-target"); });
    if(!day) return;
    day.classList.add("drop-target");
    const dl=day.querySelector(".day-list");
    const entries=[...dl.children].filter(n=>n.classList.contains("entry") && !n.classList.contains("dragging-src"));
    const before=entries.find(en=>{ const r=en.getBoundingClientRect(); return drag.y < r.top + r.height/2; });
    if(before){ if(drag.ph.nextElementSibling!==before) dl.insertBefore(drag.ph, before); }
    else if(dl.lastElementChild!==drag.ph) dl.append(drag.ph);
    drag.placed=true;
  }
  function autoScroll(){
    if(!drag) return;
    const edge=70, h=window.innerHeight; let dy=0;
    if(drag.y<edge) dy=-Math.ceil((edge-drag.y)/4);
    else if(drag.y>h-edge) dy=Math.ceil((drag.y-(h-edge))/4);
    if(dy){ window.scrollBy(0,dy); placePh(); }
    drag.raf=requestAnimationFrame(autoScroll);
  }
  function endDragUI(){
    cancelAnimationFrame(drag.raf);
    drag.ghost.remove(); drag.ph.remove(); drag.src.classList.remove("dragging-src");
    document.body.classList.remove("is-dragging");
    document.querySelectorAll(".day.drop-target").forEach(d=>d.classList.remove("drop-target"));
    window.removeEventListener("pointermove",onDragMove);
    window.removeEventListener("pointerup",onDragEnd);
    window.removeEventListener("pointercancel",onDragCancel);
    window.removeEventListener("keydown",onDragKey);
    drag=null;
  }
  function finishDeferred(){ if(deferred){ deferred=false; load(); } }
  function onDragCancel(){ if(!drag) return; endDragUI(); render(); finishDeferred(); }
  function onDragKey(e){ if(e.key==="Escape"){ e.preventDefault(); onDragCancel(); } }
  async function onDragEnd(){
    if(!drag) return;
    const d=drag;
    const dl=d.ph.parentElement;
    if(!d.placed || !dl || !dl.classList.contains("day-list")){ endDragUI(); render(); finishDeferred(); return; }
    const day=dl.dataset.day;
    const prevEl=neighborEntry(d.ph,"previousElementSibling"), nextEl=neighborEntry(d.ph,"nextElementSibling");
    const ids=[];
    for(const n of dl.children){
      if(n===d.ph) ids.push(d.kind==="item" ? d.id : "__new__");
      else if(n.classList.contains("entry") && !n.classList.contains("dragging-src")) ids.push(n.dataset.id);
    }
    endDragUI();
    if(d.kind==="item"){
      const it=items.find(i=>i.id===d.id);
      if(!it || (day===d.origDay && prevEl===d.origPrev && nextEl===d.origNext)){ render(); finishDeferred(); return; }
      const fromDay=it.day;
      const prev=await applyOrder(day, ids);
      if(prev){
        const msg="Moved "+it.name+(fromDay!==day ? " to "+fmtDay(day) : "")+".";
        setStatus(msg); T.toast(msg, ()=>restoreOrder(prev));
      }
    }else{
      const p=places.find(x=>x.id===d.id); if(!p){ render(); finishDeferred(); return; }
      const idx=ids.indexOf("__new__");
      render();
      const { data, error } = await sb.from("schedule_items")
        .insert({ ...placeRec(p), day, start_time:null, end_time:null, slot:"", note:"", position:idx+1, ...T.byNew() }).select("*").single();
      if(error){ setStatus(errMsg(error)); }
      else{
        items.push(data); ids[idx]=data.id;
        lastDay=day;
        const prev=await applyOrder(day, ids);
        if(prev){
          setStatus("Scheduled "+p.name+" on "+fmtDay(day)+". Use Change time to give it a time.");
          T.toast("Scheduled "+p.name+" on "+fmtDay(day)+".", async()=>{
            T.ok(await sb.from("schedule_items").delete().eq("id",data.id));
            await restoreOrder(prev.filter(x=>x.id!==data.id)); await load(true);
          });
        }
      }
    }
    finishDeferred();
  }

  // Keyboard: arrow keys on a handle move the item one slot, crossing into the next/previous day.
  async function keyMove(e, it){
    if(e.key!=="ArrowUp" && e.key!=="ArrowDown") return;
    e.preventDefault();
    const days=[...new Set([...tripDays(), ...items.map(i=>i.day)])].sort();
    const ids=sortDay(dayItems(it.day)).map(i=>i.id);
    const idx=ids.indexOf(it.id);
    let day=it.day, order;
    if(e.key==="ArrowUp"){
      if(idx>0){ order=[...ids]; [order[idx-1],order[idx]]=[order[idx],order[idx-1]]; }
      else{ const di=days.indexOf(it.day); if(di<=0) return; day=days[di-1]; order=[...sortDay(dayItems(day)).map(i=>i.id), it.id]; }
    }else{
      if(idx<ids.length-1){ order=[...ids]; [order[idx+1],order[idx]]=[order[idx],order[idx+1]]; }
      else{ const di=days.indexOf(it.day); if(di>=days.length-1) return; day=days[di+1]; order=[it.id, ...sortDay(dayItems(day)).map(i=>i.id)]; }
    }
    const prev=await applyOrder(day, order);
    const hnd=document.querySelector('.entry[data-id="'+it.id+'"] .handle');
    if(hnd){ hnd.focus(); hnd.scrollIntoView({block:"nearest"}); }
    if(prev){
      setStatus(it.name+": "+fmtDay(day)+", "+(order.indexOf(it.id)+1)+" of "+order.length+".");
      T.toast("Moved "+it.name+".", ()=>restoreOrder(prev));
    }
  }

  async function sortByTime(day){
    const list=sortDay(dayItems(day));
    const timed=list.filter(i=>eff(i)).sort((a,b)=>eff(a)<eff(b)?-1:eff(a)>eff(b)?1:0);
    let k=0; const order=list.map(i=>eff(i) ? timed[k++].id : i.id);   // "Anytime" items keep their slots
    const prev=await applyOrder(day, order);
    if(prev){ setStatus("Sorted "+fmtDay(day)+" by time."); T.toast("Sorted "+fmtDay(day)+" by time.", ()=>restoreOrder(prev)); }
  }

  // Move everything on day A to day B and vice versa (positions kept). Warns when booked or timed items are involved.
  async function swapDays(a, b, locks){
    if(locks && !confirm(fmtDay(a)+" ↔ "+fmtDay(b)+": "+locks+" stop"+(locks>1?"s have":" has")+" a fixed time or a booking. Those won't move themselves. Swap anyway?")) return;
    const A=items.filter(i=>i.day===a), B=items.filter(i=>i.day===b);
    const prev=[...A,...B].map(i=>({ id:i.id, day:i.day, position:i.position }));
    for(const i of A) i.day=b; for(const i of B) i.day=a;
    render();
    const res=await Promise.all([...A,...B].map(i=>sb.from("schedule_items").update({ day:i.day, ...T.by() }).eq("id",i.id)));
    if(res.some(r=>r.error)){ setStatus("Couldn't swap those days. Reloading."); await load(true); return; }
    const msg="Swapped "+fmtDay(a)+" and "+fmtDay(b)+".";
    setStatus(msg); T.toast(msg, ()=>restoreOrder(prev));
  }

  // "Verified open on <day>": someone called or checked, so trust that over Google's hours.
  function checkEditor(it){
    const key="check:"+it.id, cur=checkFor(it.place_id, it.day);
    if(!open || open.key!==key || !open.draft) open={ key, fresh:open&&open.key===key&&open.fresh, draft:{
      status: cur ? cur.status : "open", from: cur && cur.open_from ? hhmm(cur.open_from) : "", to: cur && cur.open_to ? hhmm(cur.open_to) : "", note: cur ? cur.note||"" : "" } };
    const d=open.draft;
    const box=el("div","editor check-editor"); box.setAttribute("role","group"); box.setAttribute("aria-label","Verified hours for "+it.name+" on "+fmtDay(it.day));
    box.append(el("div","editor-title","Hours for "+fmtDay(it.day)+(HOLIDAYS[it.day]?" ("+HOLIDAYS[it.day]+")":"")+" — what did you confirm?"));
    const lab=(t,ctrl)=>{ const l=el("label"); l.append(t,ctrl); return l; };
    const st=el("select"); for(const [v,t] of [["open","Open that day"],["closed","Closed that day"]]){ const o=el("option","",t); o.value=v; st.append(o); } st.value=d.status;
    st.addEventListener("change",()=>{ d.status=st.value; tr.hidden=d.status!=="open"; });
    const fi=el("input"); fi.type="time"; fi.step=300; fi.value=d.from; fi.addEventListener("input",()=>{ d.from=fi.value; });
    const ti=el("input"); ti.type="time"; ti.step=300; ti.value=d.to; ti.addEventListener("input",()=>{ d.to=ti.value; });
    const ni=el("input"); ni.type="text"; ni.maxLength=200; ni.placeholder="e.g. called 12/20, last seating 8pm"; ni.value=d.note; ni.addEventListener("input",()=>{ d.note=ni.value; });
    const r1=el("div","row two"); r1.append(lab("Status",st));
    const tr=el("div","row two"); tr.append(lab("Opens (optional)",fi), lab("Closes (optional)",ti)); tr.hidden=d.status!=="open";
    const err=el("div","err"); err.setAttribute("role","alert");
    const btns=el("div","btns");
    const save=el("button","btn btn-primary","Save"); save.type="button";
    const cancel=el("button","btn btn-ghost","Cancel"); cancel.type="button"; cancel.onclick=()=>{ open=null; render(); };
    save.onclick=async()=>{
      if(d.status==="open" && d.from && d.to && d.to<=d.from){ err.textContent="Closing time has to be after opening time."; return; }
      save.disabled=true;
      const rec={ place_id:it.place_id, day:it.day, status:d.status, open_from: d.status==="open" && d.from ? d.from : null, open_to: d.status==="open" && d.to ? d.to : null,
                  note:d.note.trim().slice(0,200), checked_by:T.rawName(), checked_at:new Date().toISOString() };
      const { error } = await sb.from("place_checks").upsert(rec, { onConflict:"place_id,day" });
      save.disabled=false;
      if(error){ err.textContent="That didn't save. Try again."; return; }
      checks.set(it.place_id+"|"+it.day, rec); open=null; render();
      T.toast(it.name+": "+checkLabel(rec)+".", async()=>{
        if(cur) T.ok(await sb.from("place_checks").upsert(cur, { onConflict:"place_id,day" })); else T.ok(await sb.from("place_checks").delete().eq("place_id",it.place_id).eq("day",it.day));
        await load(true);
      });
    };
    btns.append(save,cancel);
    if(cur){ const clr=el("button","btn btn-ghost","Clear check"); clr.type="button"; clr.onclick=async()=>{ const { error } = await sb.from("place_checks").delete().eq("place_id",it.place_id).eq("day",it.day); if(error){ err.textContent="Couldn't clear that."; return; } checks.delete(it.place_id+"|"+it.day); open=null; render(); }; btns.append(clr); }
    box.append(r1,tr,lab("Note (optional)",ni),err,btns);
    if(open.fresh){ open.fresh=false; setTimeout(()=>{ st.focus(); box.scrollIntoView({block:"nearest"}); },0); }
    return box;
  }

  function toggleThread(id){
    if(openThreads.has(id)) openThreads.delete(id); else openThreads.add(id);
    render();
    if(openThreads.has(id)){ const t=document.querySelector('[data-focus-key="thread:s:'+id+'"]'); if(t) t.focus(); }
  }
  // Redraw everything, keeping keyboard focus on the same control (handles, comment boxes, buttons).
  function render(){ T.preserveFocus(()=>{ renderSchedule(); renderPool(); renderCustom(); }); paintFab(); if(budgetOpen && !(document.activeElement && document.activeElement.dataset && document.activeElement.dataset.focusKey==="party")) paintBudget(); }

  $("trashBtn").addEventListener("click",()=>T.openTrash({
    load: async()=>{
      const { data, error } = await sb.from("schedule_items").select("id,name,day,start_time,slot,deleted_at,updated_by").not("deleted_at","is",null).order("deleted_at",{ascending:false});
      if(error) throw error;
      return data.map(r=>({ ...r, sub:fmtDay(r.day)+" · "+whenText(r), by:r.updated_by }));
    },
    restore: async(r)=>{ T.ok(await sb.from("schedule_items").update({ deleted_at:null, ...T.by() }).eq("id",r.id)); await load(true); },
    purge: async(r)=>{ T.ok(await sb.from("schedule_items").delete().eq("id",r.id)); }
  }));

  // ---------- travel between stops (rough estimates; exact Google routes on request) ----------
  let home=null, dayRoutes=new Map();
  const openMaps=new Set(), pendingMaps=[], mapViews=new Map();
  function homeLL(){ return home && typeof home.lat==="number" ? [home.lat, home.lng] : null; }
  function legRow(l){
    const r=el("div","leg"+(l.exact?" exact":""));
    const how = l.mode==="walk" ? "walk" : "by subway/bus";
    const dist = l.mi>=0.1 ? " · "+(l.mi<10?l.mi.toFixed(1):Math.round(l.mi))+" mi" : "";
    const txt = (l.fromHome ? "🏠 From home: " : l.toHome ? "🏠 Back home: " : "↓ ")+(l.exact?"":"~")+fmtDur(l.min)+" "+how+dist;
    r.append(el("span","",txt));
    r.setAttribute("aria-label",(l.exact?"":"About ")+fmtDur(l.min)+" "+how+(l.fromHome?" from home":l.toHome?" back home":" to the next stop"));
    return r;
  }
  function dayTools(day, trip, list){
    const row=el("div","day-tools");
    const cal=el("button","link","📅 Calendar"); cal.type="button"; cal.dataset.focusKey="cal:"+day;
    cal.title="Download this day as a calendar file";
    cal.onclick=()=>downloadICS(list, "nyc-trip-"+day+".ics", "NYC trip · "+fmtDay(day));
    const pr=el("button","link","🖨 Print"); pr.type="button"; pr.dataset.focusKey="print:"+day;
    pr.onclick=()=>printDays([day]);
    row.append(cal, pr);
    if(!trip.legs.length) return row;
    const mb=el("button","link",openMaps.has(day)?"Hide map":"🗺 Map"); mb.type="button"; mb.dataset.focusKey="map:"+day;
    mb.setAttribute("aria-expanded",openMaps.has(day)?"true":"false");
    mb.onclick=()=>{ if(openMaps.has(day)) openMaps.delete(day); else openMaps.add(day); render(); };
    row.prepend(mb);
    if(trip.exact){
      row.append(el("span","route-note","✓ Exact times from Google · "+T.ago(trip.saved.computed_at)));
    }else{
      if(trip.stale) row.append(el("span","route-note","Plans changed since the last exact check"));
      const ex=el("button","link",trip.stale?"Recheck exact times":"Get exact times"); ex.type="button"; ex.dataset.focusKey="exact:"+day;
      ex.title="Asks Google for real walking and transit times for this day (uses your Google quota)";
      ex.onclick=()=>getExactTimes(day, trip, ex);
      row.append(ex);
    }
    return row;
  }
  async function getExactTimes(day, trip, btn){
    btn.disabled=true; btn.textContent="Checking with Google…";
    const legs=trip.legs.map(l=>({ from:l.from.ll, to:l.to.ll, mode:l.est.mode }));
    const { data, error } = await sb.functions.invoke("place-search",{ body:{ routes:{ day, sig:trip.sig, by:T.rawName(), legs } } });
    if(error){
      let code=""; try{ code=(await error.context.json()).error; }catch(e){}
      T.toast(code==="routes_disabled" ? "Exact times aren't switched on yet: the Google key needs the Routes API enabled." : code==="daily_cap" ? "Today's limit for exact routes is used up. Estimates stay in place; try again tomorrow." : "Couldn't get exact times right now. Try again in a bit.");
      btn.disabled=false; btn.textContent="Get exact times"; return;
    }
    dayRoutes.set(day,{ day, sig:trip.sig, legs:data.legs, computed_at:new Date().toISOString() });
    render(); T.toast("Exact travel times added for "+fmtDay(day)+".");
  }

  // ---------- bookings + budget ----------
  let party=null;   // group size for splitting costs (null = not set yet)
  async function quickBooked(it){
    const prev={ booking_status:it.booking_status };
    const { error } = await sb.from("schedule_items").update({ booking_status:"booked", ...T.by() }).eq("id",it.id);
    if(error){ T.toast("Couldn't update that."); return; }
    it.booking_status="booked"; render();
    T.toast("Marked "+it.name+" as booked. Add the confirmation number under Booking & cost.", async()=>{
      T.ok(await sb.from("schedule_items").update({ ...prev, ...T.by() }).eq("id",it.id)); await load(true);
    });
  }
  function bookingEditor(it){
    const key="book:"+it.id;
    if(!open || open.key!==key || !open.draft) open={ key, fresh:open&&open.key===key&&open.fresh, draft:{
      status:it.booking_status||"", conf:it.confirmation||"", url:it.booking_url||"",
      cost: it.cost!=null ? String(Number(it.cost)) : "", per: it.cost_per||"person" } };
    const d=open.draft;
    const box=el("div","editor booking-editor"); box.setAttribute("role","group"); box.setAttribute("aria-label","Booking and cost for "+it.name);
    const lab=(t,ctrl)=>{ const l=el("label"); l.append(t,ctrl); return l; };
    const sel=(opts,val,prop)=>{ const s=el("select"); for(const [v,t] of opts){ const o=el("option","",t); o.value=v; s.append(o); } s.value=val; s.addEventListener("change",()=>{ d[prop]=s.value; paint(); }); return s; };
    const inp=(type,prop,attrs)=>{ const i=el("input"); i.type=type; i.value=d[prop]; Object.assign(i,attrs||{}); i.addEventListener("input",()=>{ d[prop]=i.value; }); return i; };
    const st=sel([["","No booking needed"],["needed","Needs booking"],["booked","Booked ✓"]], d.status, "status");
    const r1=el("div","row two"); r1.append(lab("Booking",st));
    const costIn=inp("number","cost",{ min:0, max:100000, step:"0.01", placeholder:"e.g. 45", inputMode:"decimal" });
    const perSel=sel([["person","per person"],["group","total for the group"]], d.per, "per");
    const r2=el("div","row two"); r2.append(lab("Cost ($, optional)",costIn), lab("Cost is…",perSel));
    const r3=el("div","row two");
    const confIn=inp("text","conf",{ maxLength:120, placeholder:"e.g. R-48213" });
    const urlIn=inp("url","url",{ maxLength:500, placeholder:"https://…" });
    r3.append(lab("Confirmation #",confIn), lab("Booking link",urlIn));
    const err=el("div","err"); err.setAttribute("role","alert");
    function paint(){ r3.hidden = d.status!=="booked"; }
    paint();
    const btns=el("div","btns");
    const save=el("button","btn btn-primary","Save"); save.type="button";
    const cancel=el("button","btn btn-ghost","Cancel"); cancel.type="button";
    cancel.onclick=()=>{ open=null; render(); };
    save.onclick=async()=>{
      err.textContent="";
      const cost = d.cost.trim()==="" ? null : Number(d.cost);
      if(cost!=null && (!isFinite(cost) || cost<0 || cost>100000)){ err.textContent="Cost should be a number between 0 and 100,000."; costIn.focus(); return; }
      let url = d.status==="booked" ? d.url.trim() : (it.booking_url||"");
      if(url && !/^https?:\/\//i.test(url)) url="https://"+url;
      if(url && url.length>500){ err.textContent="That link is too long."; return; }
      const upd={ booking_status:d.status, cost: cost==null ? null : Math.round(cost*100)/100, cost_per:d.per,
                  confirmation: d.status==="booked" ? d.conf.trim().slice(0,120) : (it.confirmation||""), booking_url: url||null, ...T.by() };
      const prev={ booking_status:it.booking_status||"", cost:it.cost, cost_per:it.cost_per||"person", confirmation:it.confirmation||"", booking_url:it.booking_url||null };
      save.disabled=true;
      const { error } = await sb.from("schedule_items").update(upd).eq("id",it.id);
      save.disabled=false;
      if(error){ err.textContent="That didn't save. Try again."; return; }
      Object.assign(it, upd); open=null; render();
      T.toast("Saved booking details for "+it.name+".", async()=>{ T.ok(await sb.from("schedule_items").update({ ...prev, ...T.by() }).eq("id",it.id)); await load(true); });
    };
    btns.append(save,cancel);
    box.append(r1,r2,r3,err,btns);
    if(open.fresh){ open.fresh=false; setTimeout(()=>{ st.focus(); box.scrollIntoView({block:"nearest"}); },0); }
    return box;
  }

  // Budget & bookings panel
  const budget=T.makeDrawer("Budget & bookings");
  let budgetOpen=false;
  budget.d.addEventListener("close",()=>{ budgetOpen=false; });
  $("budgetBtn").addEventListener("click",()=>{ budgetOpen=true; paintBudget(); budget.d.showModal(); });
  function jumpToItem(id){
    if(budget.d.open) budget.d.close();
    if(sheetIsOpen()) closeSheet(false);
    const row=document.querySelector('.entry[data-id="'+id+'"]'); if(!row) return;
    row.scrollIntoView({ behavior:"smooth", block:"center" });
    waitForScrollEnd().then(()=>{ const r=document.querySelector('.entry[data-id="'+id+'"]')||row; r.classList.remove("flash"); void r.offsetWidth; r.classList.add("flash"); });
  }
  function paintBudget(){
    if(!budgetOpen) return;
    const L=budget.list; L.replaceChildren();
    const li=(cls)=>{ const x=el("li","bud"+(cls?" "+cls:"")); L.append(x); return x; };
    // group size
    const g=li(); g.append(el("h3","","Group size"));
    const pr=el("div","party");
    const pin=el("input"); pin.type="number"; pin.min=1; pin.max=50; pin.step=1; pin.value=party||""; pin.placeholder="?"; pin.setAttribute("aria-label","Number of people");
    pin.dataset.focusKey="party";
    let t=null;
    pin.addEventListener("input",()=>{ clearTimeout(t); t=setTimeout(async()=>{
      const n=parseInt(pin.value,10); if(!(n>=1 && n<=50)) return;
      const { error } = await sb.from("trip_settings").update({ value:{ size:n }, updated_at:new Date().toISOString() }).eq("key","party");
      if(error){ T.toast("Couldn't save the group size."); return; }
      party=n; render(); paintBudget(); setTimeout(()=>{ const x=budget.list.querySelector('[data-focus-key="party"]'); if(x){ x.focus(); } },0);
    },500); });
    pr.append("Splitting costs between", pin, "people");
    g.append(pr);
    if(!party) g.append(el("div","bud-note","Set this so group costs (like a shared dinner bill) can be split per person."));
    // totals
    let pp=0, ppPartial=false, grp=0, grpPartial=false, n=0, noCost=0;
    const byDay=new Map(), byCat=new Map();
    for(const it of items){
      const c=itemCost(it, party);
      if(!c){ if(it.place_id||it.booking_status) noCost++; continue; }
      n++;
      if(c.pp==null) ppPartial=true; else pp+=c.pp;
      if(c.group==null) grpPartial=true; else grp+=c.group;
      const k=it.day; byDay.set(k,(byDay.get(k)||0)+(c.pp||0));
      const cat=CAT_LABEL[it.category]||"Other"; byCat.set(cat,(byCat.get(cat)||0)+(c.pp||0));
    }
    const tot=li(); tot.append(el("h3","","Trip total"));
    if(!n){ tot.append(el("div","bud-note","No costs yet. Right-click a scheduled item → Booking & cost to add one.")); }
    else{
      const big=el("div","bud-big");
      const b1=el("div"); b1.append(el("b","",fmtUSD(pp)+(ppPartial?"+":"")), el("span","","per person"));
      const b2=el("div"); b2.append(el("b","",party ? fmtUSD(grp)+(grpPartial?"+":"") : "—"), el("span","",party ? "whole group ("+party+")" : "whole group (set group size)"));
      big.append(b1,b2); tot.append(big);
      tot.append(el("div","bud-note",n+" item"+(n>1?"s":"")+" with a cost"+(noCost?" · "+noCost+" without one yet":"")+(ppPartial?" · “+” means some group costs can't be split until you set the group size":"")));
      const bd=li(); bd.append(el("h3","","By day (per person)"));
      for(const [day,v] of [...byDay].sort()){ const r=el("div","bud-row"); r.append(el("span","",fmtDay(day)), el("b","",fmtUSD(v))); bd.append(r); }
      const bc=li(); bc.append(el("h3","","By category (per person)"));
      for(const [cat,v] of [...byCat].sort((a,b)=>b[1]-a[1])){ const r=el("div","bud-row"); r.append(el("span","",cat), el("b","",fmtUSD(v))); bc.append(r); }
    }
    // bookings
    const need=items.filter(i=>i.booking_status==="needed").sort((a,b)=>a.day<b.day?-1:1);
    const done=items.filter(i=>i.booking_status==="booked").sort((a,b)=>a.day<b.day?-1:1);
    const nb=li(); nb.append(el("h3","","Still to book ("+need.length+")"));
    if(!need.length) nb.append(el("div","bud-note","Nothing waiting on a reservation."));
    for(const it of need){
      const r=el("div","bud-row"); const left=el("div"); left.append(el("div","",it.name), el("div","sub",fmtDay(it.day)+" · "+whenText(it)));
      const go=el("button","link","Show"); go.type="button"; go.onclick=()=>jumpToItem(it.id);
      r.append(left,go); nb.append(r);
    }
    const bk=li(); bk.append(el("h3","","Booked ("+done.length+")"));
    if(!done.length) bk.append(el("div","bud-note","No confirmed bookings yet."));
    for(const it of done){
      const r=el("div","bud-row"); const left=el("div"); left.append(el("div","",it.name), el("div","sub",fmtDay(it.day)+(it.confirmation?" · #"+it.confirmation:"")));
      const right=el("div");
      if(it.booking_url){ const a=el("a","link","Reservation"); a.href=it.booking_url; a.target="_blank"; a.rel="noopener"; right.append(a," "); }
      const go=el("button","link","Show"); go.type="button"; go.onclick=()=>jumpToItem(it.id); right.append(go);
      r.append(left,right); bk.append(r);
    }
  }

  // ---------- phones: list as a bottom sheet ----------
  const mobileMQ=window.matchMedia("(max-width:820px)");
  const pool=document.getElementById("pool-panel"), fab=$("poolFab"), backdrop=$("sheetBackdrop");
  function sheetIsOpen(){ return mobileMQ.matches && pool.classList.contains("open"); }
  function openSheet(){
    pool.classList.add("open"); backdrop.classList.add("show"); document.body.classList.add("sheet-open");
    pool.setAttribute("role","dialog"); pool.setAttribute("aria-modal","true");
    fab.setAttribute("aria-expanded","true");
    setTimeout(()=>$("sheetClose").focus({preventScroll:true}),30);
  }
  function closeSheet(returnFocus=true){
    pool.classList.remove("open"); backdrop.classList.remove("show"); document.body.classList.remove("sheet-open");
    pool.removeAttribute("role"); pool.removeAttribute("aria-modal");
    fab.setAttribute("aria-expanded","false");
    if(returnFocus) fab.focus({preventScroll:true});
  }
  fab.addEventListener("click",openSheet);
  $("sheetClose").addEventListener("click",()=>closeSheet());
  backdrop.addEventListener("click",()=>closeSheet());
  document.addEventListener("keydown",e=>{ if(e.key==="Escape" && sheetIsOpen() && !drag && !document.querySelector("dialog[open]") && T.closeMenu){ if(!e.defaultPrevented) closeSheet(); } });
  mobileMQ.addEventListener("change",()=>{ if(!mobileMQ.matches) closeSheet(false); });
  function paintFab(){ const n=$("poolCount").textContent; $("fabCount").textContent = n && n!=="0" ? "· "+n : ""; }
  new MutationObserver(paintFab).observe($("poolCount"),{ childList:true, characterData:true, subtree:true });

  // ---------- day summaries + trip strip ----------
  function renderStrip(byDay, sums){
    const strip=el("nav","strip"); strip.setAttribute("aria-label","Trip days");
    for(const day of tripDays()){
      const sm=sums.get(day)||{n:0};
      const b=el("button","sday"+(sm.n>=5?" l3":sm.n>=3?" l2":sm.n>=1?" l1":"")+(HOLIDAYS[day]?" hol":"")); b.type="button";
      const dd=new Date(day+"T12:00:00Z");
      b.append(el("span","wd",dd.toLocaleDateString(undefined,{weekday:"short",timeZone:"UTC"})), el("span","dn",String(dd.getUTCDate())), el("span","bar"));
      const wsd=wxFor(day);
      if(wsd && wsd.kind==="forecast"){ const sw=el("span","sw",wsd.emoji); b.insertBefore(sw, b.lastChild); }
      const issues = sm.n && (!sm.lunch || !sm.dinner || sm.hoursIssues || sm.toBook || sm.eventIssues);
      if(issues) b.append(el("span","dot"));
      const parts=[fmtDay(day)+(HOLIDAYS[day]?" ("+HOLIDAYS[day]+")":""), sm.n ? sm.n+(sm.n===1?" item":" items") : "nothing planned"];
      if(sm.n && !sm.dinner) parts.push("no dinner yet");
      if(sm.n && !sm.lunch) parts.push("no lunch yet");
      if(sm.hoursIssues) parts.push(sm.hoursIssues+" hours conflict"+(sm.hoursIssues>1?"s":""));
      if(sm.toBook) parts.push(sm.toBook+" still to book");
      if(sm.eventIssues) parts.push(sm.eventIssues+" seasonal event not running that day");
      if(wsd) parts.push(wxText(wsd));
      b.title=parts.join(" · "); b.setAttribute("aria-label",parts.join(", "));
      b.onclick=()=>{
        const sec=$("day-"+day); if(!sec) return;
        sec.scrollIntoView({behavior:window.matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth", block:"start"});
        const h=sec.querySelector(".day-head"); waitForScrollEnd().then(()=>{ h.classList.remove("flash"); void h.offsetWidth; h.classList.add("flash"); });
      };
      strip.append(b);
    }
    return strip;
  }

  // ---------- near this day ----------
  let nearDay="";
  function dayStops(day){
    const byId=new Map(places.map(p=>[p.id,p]));
    return items.filter(i=>i.day===day && i.place_id).map(i=>({ name:i.name, ll:placeLatLng(byId.get(i.place_id)) })).filter(s=>s.ll);
  }
  function renderNearOptions(){
    const sel=$("nearDay"); const cur=nearDay;
    const days=[...new Set(items.map(i=>i.day))].sort().filter(d=>dayStops(d).length);
    sel.replaceChildren(); const o0=el("option","","Group by area"); o0.value=""; sel.append(o0);
    for(const d of days){ const o=el("option","","Near "+fmtDay(d).replace(/^\w+day, /,(m)=>m.slice(0,3)+", ")); o.value=d; sel.append(o); }
    if(cur && !days.includes(cur)) nearDay="";
    sel.value=nearDay;
  }
  $("nearDay").addEventListener("change",e=>{ nearDay=e.target.value; renderPool(); });
  let searchTimer=null;
  $("poolSearch").addEventListener("input",()=>{ clearTimeout(searchTimer); searchTimer=setTimeout(()=>renderPool(),120); });
  $("poolSearch").dataset.focusKey="pool-search";

  // ---------- keep hours fresh as dates approach (exact holiday hours appear ~a week out) ----------
  const refreshed=new Set();
  async function refreshHoursSoon(){
    const today=todayNY(), soon=addDays(today,7);
    const ids=[...new Set(items.filter(i=>i.place_id && i.day>=today && i.day<=soon).map(i=>i.place_id))].filter(id=>{
      const p=places.find(x=>x.id===id); if(!p || !p.google_place_id || refreshed.has(id)) return false;
      return !p.hours_checked_at || Date.now()-new Date(p.hours_checked_at).getTime() > 12*3600e3;
    }).slice(0,25);
    if(!ids.length) return;
    ids.forEach(id=>refreshed.add(id));
    try{ await sb.functions.invoke("place-search",{ body:{ refresh:ids } }); }catch(e){}   // updates arrive via live sync
  }

  // ---------- printing ----------
  function downloadICS(list, filename, title){
    list=list.slice().sort((a,b)=>a.day<b.day?-1:a.day>b.day?1:a.position-b.position);
    if(!list.length){ T.toast("Nothing scheduled to export yet."); return; }
    const blob=new Blob([buildICS(list, title, party, homeUrl())],{ type:"text/calendar;charset=utf-8" });
    const a=document.createElement("a"); a.href=URL.createObjectURL(blob); a.download=filename; document.body.append(a); a.click();
    setTimeout(()=>{ URL.revokeObjectURL(a.href); a.remove(); },2000);
    T.toast("Downloaded "+list.length+" event"+(list.length>1?"s":"")+". Open the file to add "+(list.length>1?"them":"it")+" to your calendar.");
  }
  function printDays(days){
    let first=true;
    document.querySelectorAll(".day").forEach(d=>{
      const on=(!days || days.includes(d.id.slice(4))) && !d.classList.contains("is-empty");
      d.classList.toggle("print-me",on); d.classList.toggle("print-first", on && first); if(on) first=false;
    });
    if(first){ T.toast("Nothing scheduled to print yet."); return; }
    document.body.dataset.print="1";
    setTimeout(()=>window.print(),60);
  }
  window.addEventListener("afterprint",()=>{ delete document.body.dataset.print; document.querySelectorAll(".print-me,.print-first").forEach(x=>x.classList.remove("print-me","print-first")); });

  // ---------- install / offline help ----------
  let installPrompt=null;
  window.addEventListener("beforeinstallprompt",e=>{ e.preventDefault(); installPrompt=e; });
  const installDr=T.makeDrawer("Use it offline","Add the trip to your home screen. After it's opened once with a connection, your plan stays available without signal.");
  async function showInstallHelp(){
    if(installPrompt){ installPrompt.prompt(); const r=await installPrompt.userChoice.catch(()=>null); installPrompt=null; if(r && r.outcome==="accepted"){ T.toast("Installed. Open “NYC Trip” from your home screen."); return; } }
    const L=installDr.list; L.replaceChildren();
    for(const [h,t] of [["iPhone / iPad (Safari)","Tap the Share button, then “Add to Home Screen”."],
                        ["Android (Chrome)","Tap ⋮ in the top corner, then “Install app” or “Add to Home screen”."],
                        ["Computer (Chrome / Edge)","Click the install icon at the right end of the address bar."],
                        ["Offline","Open the trip once while you have signal (this page and the Places page). After that it works underground; changes need a connection."]]){
      const li=el("li","act"); li.append(el("b","",h), el("div","",t)); L.append(li);
    }
    installDr.d.showModal();
  }

  $("exportBtn").addEventListener("click",(e)=>{
    const btn=e.currentTarget, r=btn.getBoundingClientRect();
    T.openMenu({ title:"Take it with you", x:r.left, y:r.bottom+4, focusFirst:e.detail===0, returnTo:btn, items:[
      { label:"📅 Whole trip → calendar file", fn:()=>downloadICS(items, "nyc-trip.ics", "NYC trip") },
      { label:"🖨 Print the whole trip", fn:()=>printDays(null) },
      "-",
      { label:"📱 Use it offline / add to home screen", fn:showInstallHelp }
    ]});
  });

  // ---------- seasonal events ----------
  let eventsById=new Map();

  // ---------- weather (Open-Meteo, free; cached on the device) ----------
  let wx={ forecast:{}, typical:{} };
  try{ const c=JSON.parse(localStorage.getItem("trip-wx")||"null"); if(c && c.v===1) wx=c; }catch(e){}
  function wxEmoji(code, snow){
    if(snow>=0.4 || (code>=71 && code<=77) || code===85 || code===86) return "🌨";
    if(code>=95) return "⛈"; if(code>=61 && code<=67 || code>=80 && code<=82) return "🌧"; if(code>=51 && code<=57) return "🌦";
    if(code===45 || code===48) return "🌫"; if(code===3) return "☁️"; if(code===2) return "⛅"; if(code===1) return "🌤"; return "☀️";
  }
  async function loadWeather(){
    const now=Date.now(); let changed=false;
    const Q="latitude=40.758&longitude=-73.9855&temperature_unit=fahrenheit&precipitation_unit=inch&timezone=America%2FNew_York";
    if(!wx.fAt || now-wx.fAt > 3*3600e3){
      try{
        const j=await (await fetch("https://api.open-meteo.com/v1/forecast?"+Q+"&forecast_days=16&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,snowfall_sum")).json();
        const f={}; j.daily.time.forEach((d,i)=>{ f[d]={ code:j.daily.weather_code[i], hi:Math.round(j.daily.temperature_2m_max[i]), lo:Math.round(j.daily.temperature_2m_min[i]), pop:j.daily.precipitation_probability_max[i]||0, snow:j.daily.snowfall_sum[i]||0 }; });
        wx.forecast=f; wx.fAt=now; changed=true;
      }catch(e){}
    }
    if(!wx.tAt || now-wx.tAt > 20*86400e3){
      try{
        // "Typical" = the same dates over the last five winters (the trip stays inside one calendar year).
        const years=[2021,2022,2023,2024,2025];
        const all=await Promise.all(years.map(y=>fetch("https://archive-api.open-meteo.com/v1/archive?"+Q+"&start_date="+y+TRIP_START.slice(4)+"&end_date="+y+TRIP_END.slice(4)+"&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,snowfall_sum").then(r=>r.json())));
        const acc={};
        for(const j of all){ if(!j.daily) continue; j.daily.time.forEach((d,i)=>{ const k=d.slice(5), a=acc[k]||(acc[k]={ hi:0, lo:0, n:0, wet:0, snow:0 });
          a.hi+=j.daily.temperature_2m_max[i]; a.lo+=j.daily.temperature_2m_min[i]; a.n++;
          if((j.daily.precipitation_sum[i]||0)>=0.04) a.wet++; if((j.daily.snowfall_sum[i]||0)>=0.4) a.snow++; }); }
        const t={}; for(const k in acc){ const a=acc[k]; t[k]={ hi:Math.round(a.hi/a.n), lo:Math.round(a.lo/a.n), wet:a.wet, snow:a.snow, n:a.n }; }
        if(Object.keys(t).length){ wx.typical=t; wx.tAt=now; changed=true; }
      }catch(e){}
    }
    if(changed){ wx.v=1; try{ localStorage.setItem("trip-wx", JSON.stringify(wx)); }catch(e){} render(); }
  }
  function wxFor(day){
    const f=wx.forecast && wx.forecast[day];
    if(f) return { kind:"forecast", emoji:wxEmoji(f.code,f.snow), hi:f.hi, lo:f.lo, pop:f.pop, snow:f.snow, wet: f.pop>=60 || f.snow>=0.4 };
    const t=wx.typical && wx.typical[day.slice(5)];
    if(t) return { kind:"typical", hi:t.hi, lo:t.lo, wet:t.wet, snow:t.snow, n:t.n };
    return null;
  }
  function wxText(w){
    return w.kind==="forecast" ? w.emoji+" "+w.hi+"°/"+w.lo+"°"+(w.pop>=20 ? " · "+w.pop+"% "+(w.snow>=0.1?"snow":"rain") : "")
                               : "Usually "+w.hi+"°/"+w.lo+"°";
  }
  function wxTitle(w){
    return w.kind==="forecast" ? "Forecast for Midtown: high "+w.hi+"°F, low "+w.lo+"°F, "+w.pop+"% chance of precipitation"
      : "Typical for this date (average of the last "+w.n+" winters): high "+w.hi+"°F, low "+w.lo+"°F. Rain or snow fell on "+w.wet+" of "+w.n+" of those days"+(w.snow?", snow on "+w.snow:"")+". The real forecast appears here about 16 days out.";
  }

  T.onOnline(()=>{ load(true); loadWeather(); });   // catch up after being offline
  load().then(()=>{ T.maybeAskName(); refreshHoursSoon(); loadWeather(); });