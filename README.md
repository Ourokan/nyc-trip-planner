# NYC trip planner

Live at **https://ourokan.github.io/nyc-trip-planner/**

A shared trip planner for a group: look up places, vote and comment, drag them onto a day-by-day itinerary, and settle up money at the end. Anyone with the link can add and change things; changes sync live. No accounts: you pick a name once per phone.

## Pages

- **Places** (`index.html`): Google Maps lookups, categories, votes, comments, descriptions, indoor/outdoor tags, the Holiday pack and the Nerd pack of suggestions, a map of everything.
- **Itinerary** (`itinerary.html`): drag-and-drop schedule across the trip days, travel-time estimates (exact Google routes on request), opening-hours and holiday checks, hand-verified hours, packed-day warnings, weather with a one-tap rain-plan swap, bookings and budget, calendar export, printable day sheets, offline support.
- **Settle up** (`settle.html`): snap a receipt, it's read by OCR and turned into an expense; split evenly or unevenly; balances per person; the fewest payments to square everyone up; recorded payments.

## Development

```
npm install
npm run dev        # http://localhost:5173/nyc-trip-planner/
npm test           # vitest: src/lib logic (hours, travel, schedule, settle, receipt parsing)
npx eslint src test
npm run build      # dist/ (hashed assets + service worker)
```

Layout: `src/pages/*.js` are the page entry points, `src/lib/*.js` is pure logic with tests in `test/`, `src/styles/` the CSS, `src/shared.js` the bits every page uses (name, toasts, activity, comments, menus, trash, error reporting). `supabase/` holds the migrations and the `place-search` Edge Function.

## Deploy

Pushing to `main` runs `.github/workflows/deploy.yml`: lint → tests → build → GitHub Pages. The repo's Pages source must be set to **GitHub Actions** (Settings → Pages → Source).

## Backend (Supabase project `jkehxprjvrivlzkgkvgw`)

Tables, all with row-level security and column-level grants (see `supabase/migrations/`): `places`, `schedule_items`, `votes`, `comments`, `people`, `activity`, `trip_settings`, `day_routes`, `seasonal_events` (holiday + nerd packs), `place_checks` (hand-verified hours), `expenses` / `expense_shares` / `payments` (settle up), `client_errors` (write-only error reports), `api_usage` (daily caps). Receipt photos go in the public `receipts` storage bucket under random names.

Edge Function `place-search` secrets:

- `GOOGLE_PLACES_API_KEY` — Places API (New) for lookups and hours; Routes API for exact travel times. Set a quota cap in Google Cloud too.
- `GEMINI_API_KEY` (optional) — reads receipt photos with Gemini (`GEMINI_MODEL` defaults to `gemini-2.0-flash`). Without it, receipts are read on the phone with Tesseract.js, which is fine for printed receipts.

The function enforces per-day caps (lookups 300, route legs 150, OCR 150) via `api_usage`; past the cap it returns `daily_cap` and the app falls back to manual entry.

## Notes

- The Supabase anon key in `src/config.js` is meant to be public. Access is controlled by RLS.
- Since anyone with the link can remove things, share it only with people you trust. Removed items wait in the trash.
- Error reports: `select * from client_errors order by id desc` in the Supabase SQL editor.
