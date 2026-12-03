import { describe, it, expect } from "vitest";
import { sortDay, chronoPosition, overlapsIn, outOfOrder, daySummary, packedReasons, rainSwap, itemCost } from "../src/lib/schedule.js";
import { estimateLeg, dayTravel, miles } from "../src/lib/travel.js";

const it_ = (o)=>({ id:o.id||Math.random().toString(36).slice(2), position:0, created_at:"2026-01-01", category:"attraction", ...o });

describe("ordering", ()=>{
  it("sorts by position, then time, then creation", ()=>{
    const a=it_({ id:"a", position:2 }), b=it_({ id:"b", position:1, start_time:"10:00:00" }), c=it_({ id:"c", position:1, start_time:"09:00:00" });
    expect(sortDay([a,b,c]).map(x=>x.id)).toEqual(["c","b","a"]);
  });
  it("slots a timed item between its neighbours", ()=>{
    const list=[it_({ position:1, start_time:"09:00:00" }), it_({ position:2, start_time:"12:00:00" }), it_({ position:3, start_time:"18:00:00" })];
    expect(chronoPosition(list, "10:30")).toBe(1.5);
    expect(chronoPosition(list, "08:00")).toBe(0);
    expect(chronoPosition(list, "20:00")).toBe(4);
    expect(chronoPosition(list, "")).toBe(4);
    expect(chronoPosition([], "10:00")).toBe(1);
  });
});

describe("conflicts", ()=>{
  it("finds overlapping timed items", ()=>{
    const a=it_({ id:"a", name:"Met", start_time:"10:00:00", end_time:"12:00:00" });
    const b=it_({ id:"b", name:"MoMA", start_time:"11:30:00" });
    const c=it_({ id:"c", name:"Lunch", start_time:"12:00:00", end_time:"13:00:00" });
    const o=overlapsIn([a,b,c]);
    expect(o.get("a")).toBe("MoMA"); expect(o.get("b")).toBe("Met"); expect(o.has("c")).toBe(false);
  });
  it("flags items earlier than something above them", ()=>{
    const list=[it_({ id:"a", start_time:"10:00:00" }), it_({ id:"b", slot:"morning" }), it_({ id:"c", start_time:"14:00:00" })];
    expect([...outOfOrder(list)]).toEqual(["b"]);   // morning (09:00) sits after a 10:00 item
  });
});

describe("travel", ()=>{
  const rock=[40.7587,-73.9787], bryant=[40.7536,-73.9832], flushing=[40.7596,-73.8301];
  it("walks short hops and rides long ones", ()=>{
    expect(miles(rock,bryant)).toBeCloseTo(0.43, 1);
    expect(estimateLeg(rock,bryant).mode).toBe("walk");
    const leg=estimateLeg(flushing,rock);
    expect(leg.mode).toBe("transit"); expect(leg.min).toBeGreaterThan(30); expect(leg.min).toBeLessThan(60);
  });
  it("builds home → stops → home with walking mileage", ()=>{
    const placeById=new Map([["p1",{ lat:rock[0], lng:rock[1] }],["p2",{ lat:bryant[0], lng:bryant[1] }]]);
    const list=[it_({ id:"a", place_id:"p1", name:"Rock" }), it_({ id:"b", place_id:"p2", name:"Bryant" }), it_({ id:"c", place_id:null, name:"Custom" })];
    const t=dayTravel("2026-12-20", list, placeById, flushing, undefined);
    expect(t.legs.length).toBe(3);
    expect(t.legs[0].fromHome).toBe(true); expect(t.legs[2].toHome).toBe(true);
    expect(t.legs[1].mode).toBe("walk");
    expect(t.walkMi).toBeGreaterThan(1);
    expect(t.exact).toBe(false);
  });
  it("uses saved exact legs when the signature matches", ()=>{
    const placeById=new Map([["p1",{ lat:rock[0], lng:rock[1] }]]);
    const list=[it_({ id:"a", place_id:"p1", name:"Rock" })];
    const est=dayTravel("d", list, placeById, flushing, undefined);
    const saved={ sig:est.sig, legs:[{ ok:true, min:41, mode:"transit" },{ ok:true, min:39, mode:"transit" }] };
    const t=dayTravel("d", list, placeById, flushing, saved);
    expect(t.exact).toBe(true); expect(t.total).toBe(80);
    expect(dayTravel("d", list, placeById, flushing, { ...saved, sig:"old" }).stale).toBe(true);
  });
});

describe("day summary", ()=>{
  const ctx={ placeById:new Map([["m",{ type:"Museum" }],["p",{ type:"Park" }]]), party:6, eventsById:new Map(), checkFor:()=>null };
  it("counts meals, outdoor stops, hard starts and costs", ()=>{
    const list=[it_({ category:"restaurant", slot:"lunch" }), it_({ category:"restaurant", start_time:"19:30:00" }),
      it_({ place_id:"p", start_time:"10:00:00" }), it_({ place_id:"m", start_time:"14:00:00", cost:30, cost_per:"person" }), it_({ cost:120, cost_per:"group" })];
    const s=daySummary(list, ctx);
    expect(s.lunch).toBe(true); expect(s.dinner).toBe(true);
    expect(s.outdoor).toBe(1); expect(s.indoor).toBe(1);
    expect(s.hardStarts).toBe(3); expect(s.spanHours).toBeCloseTo(10.5);
    expect(s.pp).toBe(50); expect(s.costN).toBe(2);
  });
  it("counts holiday stops nobody has verified", ()=>{
    const list=[it_({ day:"2026-12-25", place_id:"m" }), it_({ day:"2026-12-25", place_id:"p" })];
    expect(daySummary(list, ctx).unverifiedHoliday).toBe(2);
    expect(daySummary(list, { ...ctx, checkFor:(id)=>id==="m"?{ status:"open" }:null }).unverifiedHoliday).toBe(1);
  });
  it("splits group costs by party size", ()=>{
    expect(itemCost({ cost:120, cost_per:"group" }, 6)).toEqual({ pp:20, group:120 });
    expect(itemCost({ cost:120, cost_per:"group" }, null).pp).toBeNull();
    expect(itemCost({ cost:"" }, 6)).toBeNull();
  });
});

describe("packed day", ()=>{
  it("is quiet for a normal day", ()=>{
    expect(packedReasons({ n:4, hardStarts:1, spanHours:6 }, { walkMi:2 })).toEqual([]);
  });
  it("names each reason", ()=>{
    const r=packedReasons({ n:8, hardStarts:3, spanHours:13 }, { walkMi:5.26 });
    expect(r).toEqual(["3 fixed start times","~5.3 mi on foot","8 stops","13-hour day"]);
  });
});

describe("rain swap", ()=>{
  const wet={ kind:"forecast", wet:true, pop:80 }, dry={ kind:"forecast", wet:false, pop:10 }, typical={ kind:"typical" };
  const day=(d, sum, wx, list=[])=>({ day:d, sum:{ outdoor:0, indoor:0, n:0, ...sum }, wx, list });
  it("picks a dry indoor or empty day and counts locked items", ()=>{
    const target=day("2026-12-22", { outdoor:2, n:3 }, wet, [{ start_time:"10:00:00" }]);
    const days=[target, day("2026-12-23", { indoor:2, n:2 }, dry, [{ booking_status:"booked" }]), day("2026-12-24", { n:0 }, dry), day("2026-12-26", { n:1, outdoor:1 }, typical)];
    const s=rainSwap(target, days);
    expect(s.with).toBe("2026-12-24"); expect(s.locks).toBe(1); expect(s.dryPop).toBe(10);
  });
  it("does nothing without a wet forecast or outdoor stops", ()=>{
    expect(rainSwap(day("a", { outdoor:0 }, wet), [])).toBeNull();
    expect(rainSwap(day("a", { outdoor:2 }, typical), [])).toBeNull();
    expect(rainSwap(day("a", { outdoor:2 }, wet), [day("a", { outdoor:2 }, wet)])).toBeNull();
  });
});
