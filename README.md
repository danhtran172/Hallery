# Hallery

<!-- TODO: add screenshot -->

An alternative UI for Notion databases, built around the Gallery view. You choose how every property is displayed and how cards are laid out, instead of accepting Notion's default rendering. Hallery reads Notion data and writes values back, but never changes a Notion database's schema; all display configuration lives in its own Postgres "shadow schema".

## Features

- **Connect Notion** with an internal integration token, then pick shared data sources to add as Galleries.
- **Per-property display config:** star ratings, durations, date granularity, link buttons, pills vs text, prefixes/suffixes, display-name overrides, and hiding a property from Hallery without touching Notion.
- **Card layout editor** with one editor for three view modes (Gallery card, Card Detail, Add form): image orientation and position, two-level grid layouts, merged cells and overlays.
- **Edit and write back** to Notion (title, text, number, URL, email, phone, checkbox, date, select, status, multi-select), sending only changed fields.
- **Create form** for new items, with per-field defaults (fixed, today, last value), Hallery-only required fields, and image upload to page cover, page content or a Files property.
- **Local toolbar** over a cached snapshot: full-text search, multi-condition filter, multi-level sort, grouping, category axes and random pick, all without extra Notion API calls. View state lives in the URL.
- **Covers** from the page cover, a Files/URL property or the first image in the page content, with per-page positioning and cached WebP derivatives in Supabase Storage.
- **Native galleries** stored in Hallery itself, with extra column types (colour, auto-increment key).
- **Global search** (Ctrl+K), light/dark/system theme with five accent colours.
- **Accounts** via Supabase Auth: email-code sign-up, username or email login, password reset, Google sign-in, admin/user roles; each user's workspaces and tokens are isolated.
- **Hallery Clipper** browser extension that saves the current web page as a new Gallery item with smart field filling. See [extension/README.md](extension/README.md) (Vietnamese).

## Performance

Measured results are tracked in [docs/performance.md](docs/performance.md) (production build, local Gallery of 94 items unless noted). Selected entries:

| Change | Before | After |
|---|---|---|
| Persisted Gallery snapshot | Cache miss: 3.25 s TTFB | Warm: 0.08 s TTFB |
| Serve stale snapshot up to 24 h, refresh in background | 284-item Gallery after 30 min: 4.64 s TTFB | 0.034 s TTFB |
| Server-paged cards (24 per page) | 94-card response: 634 KB | First 24 cards: 184 KB, warm TTFB 0.068 s |
| Card/Category settings read the snapshot | 0.41 s / 0.52 s | 0.040 s / 0.019 s |
| Disable viewport prefetch on card links | 24 Item Detail prefetches on first visit | 0 |
| Local 320 px WebP card covers | Original cover downloaded | 8.7-9.5 KB in 6-10 ms |
| Parsed-snapshot memo, indexed lookups, parallel reads | Warm 284-item Gallery: 27 ms TTFB | 22 ms |

## Tech stack

- **Framework:** Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4
- **Data:** Prisma 7 with `@prisma/adapter-pg`, Postgres on Supabase
- **Auth and storage:** Supabase Auth, Supabase Storage (covers)
- **Integrations:** Notion SDK v5 (`@notionhq/client`, data sources API), `sharp` for image derivatives, `@dnd-kit/core`
- **Hosting:** Vercel (region `sin1`)

## Project structure

```
src/app/           Routes: dashboard, /connect, /login, workspaces, galleries (grid, item detail, settings), API routes
src/components/    UI components (toolbar, card layout editor, property renderers, ...)
src/lib/           Notion snapshot cache, gallery query engine, auth, blob store, search
src/proxy.ts       Session check and refresh
prisma/            Schema and migrations
scripts/           Admin bootstrap, SQLite-to-Supabase copy, fast local start
extension/         Hallery Clipper browser extension
docs/              Auth setup, performance log, design notes
```

## Getting started

Requires Node.js and a Supabase project.

```bash
npm install
cp .env.example .env        # fill in DATABASE_URL, DIRECT_URL, SUPABASE_* values
npx prisma migrate deploy
npm run dev                 # http://localhost:3000
```

Production build:

```bash
npm run build               # prisma generate + next build
npm start
```

`node scripts/start.mjs` (used by `run.bat`) runs a production build locally and rebuilds only when sources change. Supabase Auth setup and the admin bootstrap are described in [docs/AUTH_SETUP.md](docs/AUTH_SETUP.md) (Vietnamese).

## Tests

There is no automated test suite; `npm run lint` runs ESLint.
