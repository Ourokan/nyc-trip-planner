// Splitting money. Amounts are in cents (integers) so nothing drifts.
export function toCents(x){ const n=Number(String(x).replace(/[^0-9.-]/g,"")); return isFinite(n) ? Math.round(n*100) : 0; }
export function fromCents(c){ return (c/100).toFixed(2); }
export function fmtCents(c){
  const neg=c<0, a=Math.abs(c);
  return (neg?"-":"")+"$"+(a/100).toLocaleString("en-US",{ minimumFractionDigits: a%100 ? 2 : 0, maximumFractionDigits:2 });
}

// Split total cents evenly between ids; the leftover pennies go to the first people (stable order).
export function splitEqual(total, ids){
  if(!ids.length) return [];
  const base=Math.floor(total/ids.length), rem=total-base*ids.length;
  return ids.map((id,i)=>({ id, cents: base+(i<rem?1:0) }));
}
// Split by weights (e.g. 2 shares for a couple); returns the same shape as splitEqual.
export function splitByWeight(total, weights){
  const sum=weights.reduce((s,w)=>s+w.w,0);
  if(!sum) return splitEqual(total, weights.map(w=>w.id));
  let used=0;
  const out=weights.map(w=>{ const c=Math.floor(total*w.w/sum); used+=c; return { id:w.id, cents:c }; });
  for(let i=0; used<total; i=(i+1)%out.length){ out[i].cents++; used++; }
  return out;
}

// Net balance per person: + means they're owed money, - means they owe.
// expenses: [{ paid_by, shares:[{person, cents}] }], payments: [{ from, to, cents }]
export function balances(expenses, payments){
  const b=new Map();
  const add=(id,c)=>{ if(!id) return; b.set(id,(b.get(id)||0)+c); };
  for(const e of expenses){
    if(e.deleted_at) continue;
    const total=e.shares.reduce((s,x)=>s+x.cents,0);
    add(e.paid_by, total);
    for(const s of e.shares) add(s.person, -s.cents);
  }
  for(const p of payments){ if(p.deleted_at) continue; add(p.from, p.cents); add(p.to, -p.cents); }
  return b;
}

// Fewest transfers that settle everyone (greedy largest-creditor / largest-debtor matching).
export function simplify(balances){
  const cred=[], debt=[];
  for(const [id,c] of balances){ if(c>0) cred.push({ id, c }); else if(c<0) debt.push({ id, c:-c }); }
  cred.sort((a,b)=>b.c-a.c || (a.id<b.id?-1:1)); debt.sort((a,b)=>b.c-a.c || (a.id<b.id?-1:1));
  const out=[];
  let i=0, j=0;
  while(i<cred.length && j<debt.length){
    const pay=Math.min(cred[i].c, debt[j].c);
    if(pay>0) out.push({ from:debt[j].id, to:cred[i].id, cents:pay });
    cred[i].c-=pay; debt[j].c-=pay;
    if(cred[i].c===0) i++;
    if(debt[j].c===0) j++;
  }
  return out;
}

// Who paid how much overall, and each person's share of the spending.
export function totals(expenses){
  let total=0; const paid=new Map(), owed=new Map();
  for(const e of expenses){
    if(e.deleted_at) continue;
    const t=e.shares.reduce((s,x)=>s+x.cents,0); total+=t;
    paid.set(e.paid_by,(paid.get(e.paid_by)||0)+t);
    for(const s of e.shares) owed.set(s.person,(owed.get(s.person)||0)+s.cents);
  }
  return { total, paid, owed };
}
