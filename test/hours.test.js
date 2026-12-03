import { describe, it, expect } from "vitest";
import { hoursCheck, intervalsFor, settingOf, eventCheck } from "../src/lib/hours.js";

// Google "regularOpeningHours.periods" shape. Day 0 = Sunday.
const open = (day, oh, om, cday, ch, cm) => ({ open:{ day, hour:oh, minute:om }, close:{ day:cday, hour:ch, minute:cm } });
const place = {
  name:"Museum",
  hours:[ open(1,10,0,1,17,0), open(2,10,0,2,17,0), open(3,10,0,3,17,0), open(4,10,0,4,17,0), open(5,10,0,5,21,0), open(6,10,0,6,17,0) ], // closed Sundays
};

describe("intervalsFor", ()=>{
  it("reads the weekday's window", ()=>{
    expect(intervalsFor(place, "2026-12-21").iv).toEqual([[600,1020]]);   // Monday
  });
  it("is empty on a closed day", ()=>{
    expect(intervalsFor(place, "2026-12-20").iv).toEqual([]);             // Sunday
  });
  it("handles a late close past midnight", ()=>{
    const bar={ hours:[ open(5,18,0,6,2,0) ] };                            // Fri 6pm – Sat 2am
    expect(intervalsFor(bar, "2026-12-25").iv).toEqual([[1080,1440]]);
    expect(intervalsFor(bar, "2026-12-26").iv).toEqual([[0,120]]);
  });
  it("prefers date-specific hours when they cover the day", ()=>{
    const p={ ...place, hours_checked_at:"2026-12-20T15:00:00Z",
      hours_current:[{ open:{ date:{year:2026,month:12,day:24}, hour:10, minute:0 }, close:{ date:{year:2026,month:12,day:24}, hour:13, minute:0 } }] };
    expect(intervalsFor(p, "2026-12-24")).toEqual({ iv:[[600,780]], exact:true });
  });
});

describe("hoursCheck", ()=>{
  it("warns when the start time is outside hours", ()=>{
    expect(hoursCheck({ day:"2026-12-21", start_time:"18:00:00" }, place, null).warn).toMatch(/Closed at 6 PM/);
  });
  it("warns when a meal slot falls outside hours", ()=>{
    expect(hoursCheck({ day:"2026-12-21", slot:"dinner" }, place, null).warn).toMatch(/Closed around dinner/);
  });
  it("is quiet when the time fits", ()=>{
    expect(hoursCheck({ day:"2026-12-25", start_time:"19:00:00", end_time:"20:30:00" }, place, null).warn).toBe("");
  });
  it("adds a holiday caveat for regular hours", ()=>{
    expect(hoursCheck({ day:"2026-12-25", slot:"morning" }, place, null).soft).toMatch(/Christmas Day/);
  });
  it("trusts a hand-verified check over Google", ()=>{
    const ck={ status:"open", open_from:"11:00:00", open_to:"16:00:00", checked_by:"Tyler" };
    const r=hoursCheck({ day:"2026-12-25", start_time:"12:00:00" }, { hours:[] }, ck);
    expect(r.verified).toBe(true); expect(r.warn).toBe(""); expect(r.label).toMatch(/Verified open 11 AM–4 PM by Tyler/);
    expect(hoursCheck({ day:"2026-12-25", start_time:"17:00:00" }, place, ck).warn).toMatch(/verified hours/);
    expect(hoursCheck({ day:"2026-12-25" }, place, { status:"closed" }).warn).toMatch(/Closed that day/);
  });
  it("asks for verification on a holiday with no hours at all", ()=>{
    expect(hoursCheck({ day:"2026-12-24", slot:"lunch" }, { name:"x" }, null).soft).toMatch(/Christmas Eve/);
    expect(hoursCheck({ day:"2026-12-22", slot:"lunch" }, { name:"x" }, null)).toBeNull();
  });
});

describe("settingOf", ()=>{
  const ev=new Map([[7,{ outdoor:true }]]);
  it("uses the tag when set, otherwise guesses from the type", ()=>{
    expect(settingOf({ setting:"indoor", type:"Park" })).toBe("indoor");
    expect(settingOf({ type:"Park" })).toBe("outdoor");
    expect(settingOf({ type:"Museum" })).toBe("indoor");
    expect(settingOf({ category:"location" })).toBe("outdoor");
    expect(settingOf({ event_id:7, type:"Museum" }, ev)).toBe("outdoor");
  });
});

describe("eventCheck", ()=>{
  const ev=new Map([[1,{ name:"Market", starts:"2026-12-01", ends:"2026-12-24", confirmed:true }], [2,{ name:"Train", starts:"2026-12-06", ends:"2026-12-27", weekdays:[0] }]]);
  it("flags a day outside the run", ()=>{
    expect(eventCheck({ day:"2026-12-26" }, { event_id:1 }, ev).warn).toMatch(/isn't running/);
    expect(eventCheck({ day:"2026-12-20" }, { event_id:1 }, ev).info).toMatch(/through Dec 24/);
  });
  it("flags the wrong weekday", ()=>{
    expect(eventCheck({ day:"2026-12-21" }, { event_id:2 }, ev).warn).toMatch(/Sundays/);
    expect(eventCheck({ day:"2026-12-20" }, { event_id:2 }, ev).warn).toBeUndefined();
  });
});
