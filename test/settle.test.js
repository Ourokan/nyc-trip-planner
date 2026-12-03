import { describe, it, expect } from "vitest";
import { splitEqual, splitByWeight, balances, simplify, totals, toCents, fmtCents } from "../src/lib/settle.js";
import { parseReceipt, parseDate } from "../src/lib/receipt.js";

describe("cents", ()=>{
  it("parses money text", ()=>{
    expect(toCents("$1,234.56")).toBe(123456); expect(toCents("12")).toBe(1200); expect(toCents("abc")).toBe(0);
    expect(fmtCents(123456)).toBe("$1,234.56"); expect(fmtCents(2000)).toBe("$20"); expect(fmtCents(-150)).toBe("-$1.50");
  });
  it("splits evenly without losing a penny", ()=>{
    const s=splitEqual(10000, ["a","b","c"]);
    expect(s.map(x=>x.cents)).toEqual([3334,3333,3333]);
    expect(s.reduce((t,x)=>t+x.cents,0)).toBe(10000);
    expect(splitEqual(5, [])).toEqual([]);
  });
  it("splits by weight", ()=>{
    const s=splitByWeight(9000, [{ id:"couple", w:2 },{ id:"solo", w:1 }]);
    expect(s).toEqual([{ id:"couple", cents:6000 },{ id:"solo", cents:3000 }]);
    expect(splitByWeight(100, [{ id:"a", w:0 },{ id:"b", w:0 }]).map(x=>x.cents)).toEqual([50,50]);
  });
});

describe("balances and settlement", ()=>{
  const six=["t","a","b","c","d","e"];
  const dinner={ paid_by:"t", shares:splitEqual(30000, six).map(s=>({ person:s.id, cents:s.cents })) };   // $300 dinner, Tyler paid
  const cab={ paid_by:"a", shares:splitEqual(6000, ["a","b","c"]).map(s=>({ person:s.id, cents:s.cents })) }; // $60 cab for three
  it("nets what everyone paid against their shares", ()=>{
    const b=balances([dinner,cab], []);
    expect(b.get("t")).toBe(25000);     // paid 300, owes 50
    expect(b.get("a")).toBe(-1000);     // paid 60, owes 50+20
    expect(b.get("b")).toBe(-7000);
    expect([...b.values()].reduce((s,x)=>s+x,0)).toBe(0);
  });
  it("records payments and ignores deleted rows", ()=>{
    const b=balances([dinner,{ ...cab, deleted_at:"x" }], [{ from:"b", to:"t", cents:5000 },{ from:"c", to:"t", cents:5000, deleted_at:"x" }]);
    expect(b.get("b")).toBe(0); expect(b.get("c")).toBe(-5000); expect(b.get("t")).toBe(20000);
  });
  it("settles with the fewest transfers", ()=>{
    const tx=simplify(balances([dinner,cab], []));
    expect(tx.length).toBe(5);                                  // five people each pay Tyler once
    expect(tx.every(t=>t.to==="t")).toBe(true);
    expect(tx.reduce((s,t)=>s+t.cents,0)).toBe(25000);
    expect(tx.find(t=>t.from==="a").cents).toBe(1000);
  });
  it("handles a chain so people don't pay through a middleman", ()=>{
    const b=new Map([["a",-1000],["b",0],["c",1000]]);
    expect(simplify(b)).toEqual([{ from:"a", to:"c", cents:1000 }]);
    expect(simplify(new Map([["a",0]]))).toEqual([]);
  });
  it("totals spending", ()=>{
    const t=totals([dinner,cab]);
    expect(t.total).toBe(36000); expect(t.paid.get("t")).toBe(30000); expect(t.owed.get("b")).toBe(7000);
  });
});

describe("receipt parsing", ()=>{
  const text=`KATZ'S DELICATESSEN
205 E HOUSTON ST
NEW YORK NY 10002
12/22/2026 7:41 PM   TABLE 14
2 PASTRAMI SANDWICH        53.90
1 MATZO BALL SOUP          9.95
3 DR BROWNS                 9.00
SUBTOTAL                  72.85
TAX                        6.47
TIP                       14.57
TOTAL                     93.89
VISA ****4417
CHANGE 0.00
THANK YOU`;
  it("pulls merchant, date, totals and items", ()=>{
    const r=parseReceipt(text);
    expect(r.merchant).toBe("Katz's Delicatessen");
    expect(r.date).toBe("2026-12-22");
    expect(r.subtotal).toBe(7285); expect(r.tax).toBe(647); expect(r.tip).toBe(1457); expect(r.total).toBe(9389);
    expect(r.items.map(i=>i.name)).toEqual(["PASTRAMI SANDWICH","MATZO BALL SOUP","DR BROWNS"]);
    expect(r.items[0].cents).toBe(5390);
  });
  it("derives a total from subtotal + tax when the total line is missing", ()=>{
    const r=parseReceipt("Joe's Pizza\nSubtotal 20.00\nTax 1.78");
    expect(r.total).toBe(2178);
  });
  it("prefers the last total line and tolerates OCR noise", ()=>{
    const r=parseReceipt("TOTAL ITEMS 3\nSub Total 1O.00\nAmount Due    $ 12.34\nTotal 12.34\n");
    expect(r.total).toBe(1234);
  });
  it("reads many date formats", ()=>{
    expect(parseDate("Dec 24, 2026")).toBe("2026-12-24");
    expect(parseDate("24 Dec 2026")).toBe("2026-12-24");
    expect(parseDate("2026-12-24 10:00")).toBe("2026-12-24");
    expect(parseDate("12-24-26")).toBe("2026-12-24");
    expect(parseDate("no date here")).toBeNull();
    expect(parseDate("13/45/2026")).toBeNull();
  });
  it("copes with an empty scan", ()=>{
    const r=parseReceipt("");
    expect(r.total).toBeNull(); expect(r.items).toEqual([]); expect(r.merchant).toBe("");
  });
});
