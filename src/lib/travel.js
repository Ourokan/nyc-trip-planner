// Distances and travel-time estimates between stops (rough; exact Google routes layered on when saved).
export function miles([a,b],[c,d]){
  const R=3958.8, r=x=>x*Math.PI/180, dLat=r(c-a), dLng=r(d-b);
  const h=Math.sin(dLat/2)**2+Math.cos(r(a))*Math.cos(r(c))*Math.sin(dLng/2)**2;
  return 2*R*Math.asin(Math.sqrt(h));
}
export function fmtMi(mi){ return mi<0.1 ? Math.round(mi*5280/10)*10+" ft" : (mi<10?mi.toFixed(1):Math.round(mi))+" mi"; }
export function walkMin(mi){ return Math.max(1, Math.round(mi*1.25*20)); }   // street grid ≈ 1.25× straight line, 3 mph
// Street distance ≈ 1.25× straight line. Walk ≤ 1 mile at 3 mph; otherwise subway ≈ 10 min to get in/out + ~3.2 min per mile.
export function estimateLeg(a,b){
  const mi=miles(a,b)*1.25;
  return mi<=1 ? { mode:"walk", min:Math.max(1,Math.round(mi*20)), mi } : { mode:"transit", min:Math.round(10+mi*3.2), mi };
}
export function routeSig(day, pts){ return day+"|"+pts.map(p=>p.ll[0].toFixed(5)+","+p.ll[1].toFixed(5)).join(";"); }
export function placeLatLng(p){ return p && typeof p.lat==="number" && typeof p.lng==="number" ? [p.lat,p.lng] : null; }
export function stopLL(it, placeById){ return placeLatLng(it.place_id && placeById.get(it.place_id)); }

// All legs for a day: home → stops (in schedule order, skipping ones without a location) → home.
// list must already be in schedule order. saved = day_routes row for the day (or undefined).
export function dayTravel(day, list, placeById, homeLL, saved){
  const stops=list.map(it=>({ it, ll:stopLL(it,placeById) })).filter(s=>s.ll);
  const h=homeLL;
  if(!stops.length) return { legs:[], total:0, exact:false, sig:"", pts:[], walkMi:0 };
  const pts=[...(h?[{ name:"Home", ll:h, home:true }]:[]), ...stops.map(s=>({ name:s.it.name, ll:s.ll, id:s.it.id, cat:s.it.category })), ...(h?[{ name:"Home", ll:h, home:true }]:[])];
  const sig=routeSig(day, pts);
  const exactLegs = saved && saved.sig===sig && Array.isArray(saved.legs) && saved.legs.length===pts.length-1 ? saved.legs : null;
  const legs=[];
  for(let i=0;i<pts.length-1;i++){
    const a=pts[i], b=pts[i+1];
    const est=estimateLeg(a.ll,b.ll);
    const ex=exactLegs && exactLegs[i] && exactLegs[i].ok ? exactLegs[i] : null;
    legs.push({ from:a, to:b, fromHome:!!a.home, toHome:!!b.home, toId:b.id||null, est,
      min: ex ? ex.min : est.min, mode: ex ? ex.mode : est.mode, mi: ex && ex.meters ? ex.meters/1609.34 : est.mi, exact:!!ex, poly: ex ? ex.poly : null });
  }
  // Walking between stops; a transit leg still means ~0.4 mi on foot at each end.
  const walkMi = legs.reduce((s,l)=> s + (l.mode==="walk" ? l.mi : 0.4), 0);
  return { legs, total:legs.reduce((s,l)=>s+l.min,0), exact:!!exactLegs && legs.every(l=>l.exact), stale: !!saved && saved.sig!==sig, saved, sig, pts, walkMi };
}
export function nearest(p, stops){
  const ll=placeLatLng(p); if(!ll) return null;
  let best=null; for(const s of stops){ const mi=miles(ll,s.ll); if(!best || mi<best.mi) best={ mi, to:s.name }; }
  return best;
}
