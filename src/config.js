// Public client config. The anon key is meant to be public; access is controlled by row-level security.
export const SUPABASE_URL = "https://jkehxprjvrivlzkgkvgw.supabase.co";
export const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImprZWh4cHJqdnJpdmx6a2drdmd3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTA5NTc4NjksImV4cCI6MjEwNjUzMzg2OX0.DfAHZ04gkjdrFKCMPyTrgIo7PYkHwFfYn0tmk8VNEhA";

// Trip window: every day in it gets a slot on the schedule.
export const TRIP_START = "2026-12-19";
export const TRIP_END = "2026-12-28";

export const CATS = {
  attraction:{label:"Attractions", cls:"b-attr", letter:"A"},
  restaurant:{label:"Restaurants", cls:"b-food", letter:"R"},
  location:{label:"Locations", cls:"b-loc", letter:"L"},
  shopping:{label:"Shopping", cls:"b-shop", letter:"S"},
  other:{label:"Other", cls:"b-other", letter:"O"}
};
export const CAT_LABEL = Object.fromEntries(Object.entries(CATS).map(([k,v])=>[k,v.label]));
export const CAT_ORDER = { attraction:0, restaurant:1, location:2, shopping:3, other:4 };
export function normCat(c){ return c==="restaurant"||c==="attraction"||c==="location"||c==="shopping" ? c : "other"; }

export const BUILD = typeof __BUILD__ !== "undefined" ? __BUILD__ : "dev";
