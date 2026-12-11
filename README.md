# bg-backend — Bindgram API

NestJS 10 + MongoDB (Mongoose) + Cloudflare R2 + Google Gemini (free tier). Deployed on Render.

## Run locally

```bash
cp .env.example .env      # set MONGODB_URI and JWT_SECRET at least
npm install
npm run start:dev         # http://localhost:4000/api
```

R2 and Gemini are optional: without them, cover uploads and AI help are switched off and everything else works.
`GET /api/health` reports `features.uploads` / `features.ai`.

## Modules

| Module | Routes (all under `/api`, all need a session unless noted) |
| --- | --- |
| auth | `GET auth/options` (public), `POST auth/register` · `auth/login` · `auth/logout` (public), `GET auth/me` |
| users | `GET/PATCH users/me` — name and settings (time zone, reading days, session length, reminder time) |
| books | `GET/POST books`, `GET/PATCH/DELETE books/:id`, `POST books/:id/primary`, `POST/DELETE books/:id/cover` (multipart `file`, R2) |
| plan | `GET books/:id/plan` — today's reading, upcoming sessions, finish estimate and the plan's assumptions |
| sessions | `GET/POST sessions`, `DELETE sessions/:id` — timed or manually logged reading; moves the bookmark |
| notes | `GET/POST notes`, `PATCH/DELETE notes/:id`, `GET notes/tags`, `POST notes/:id/organize` (AI suggestion), `POST notes/:id/organized` (accept / edit / reject) — the raw note is never changed |
| analytics | `GET home`, `GET analytics`, `GET export` (JSON backup) |
| book-search | `GET book-search?q=` (Google Books + Open Library), `GET book-search/details?id=` — everything needed to add a book: pages, ISBN, cover, description, contents, category, topics |
| ai | `GET ai/status`, `POST ai/explain`, `POST ai/book-lookup` (catalogue facts, no AI), `POST ai/book-context` (contents + AI description, category, topics) |
| health | `GET health` (public) |

Auth is a JWT in an httpOnly `bg_session` cookie (or `Authorization: Bearer`). A global guard protects every route;
`@Public()` opts out. Set `REGISTRATION_OPEN=false` once your account exists.

### How the plan works (`src/plan/plan.calc.ts`)

Pure and recalculated on every request from the bookmark, so it adapts on its own: a missed day spreads the rest
over the days ahead rather than building a backlog. Pages per day come from the target date, the pages goal, or
the minutes goal × observed pace (default 36 pages/hour until a few sessions exist). When chapters have start
pages, sessions stop at a chapter end if one is close. After 3+ days without reading, today's session shrinks to
about 10 minutes. Every plan returns its assumptions so the UI never over-claims.

## Deploy (Render)

1. Push this folder to its own Git repo.
2. Render → New → Blueprint → pick the repo (uses `render.yaml`), or create a Web Service with
   build `npm ci && npm run build`, start `npm run start:prod`, health check `/api/health`.
3. Fill in the env vars (see `.env.example`). MongoDB Atlas free tier works for `MONGODB_URI` — allow Render's
   outbound IPs or `0.0.0.0/0` in Atlas network access.
4. `CORS_ORIGIN` = your site URL. `PROXY_SECRET` = the same value you give the Cloudflare Worker.

### Cloudflare R2 (book covers)

1. Cloudflare dashboard → R2 → create bucket `bindgram`.
2. Bucket → Settings → Public access: enable the r2.dev URL (or connect a custom domain). Put it in `R2_PUBLIC_URL`.
3. R2 → Manage API tokens → create a token with *Object Read & Write* on the bucket →
   `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`. Your account ID goes in `R2_ACCOUNT_ID`.

### Adding a book is a search

`ai/book-search.service.ts` searches Google Books and Open Library together (companion books — summaries, workbooks,
journals — are ranked last). Picking a result fetches the work and its editions from Open Library (or the volume from
Google Books), chooses a typical English edition for pages/ISBN/cover, takes the table of contents from the edition
that has one, and asks Gemini for category and topics. Set `GOOGLE_BOOKS_API_KEY` (free, optional) to include Google
Books results reliably; without it Google often rate-limits and Open Library alone is used.

### AI features

- **"Make a note for me"** (`notes/notes-writer.service.ts`): the reader types a topic ("LLM"), a sentence, or a page
  ("p. 45"). `POST /notes` with `generate: true` saves it and writes a study note in the background — title, summary,
  Markdown explanation, key points, example, analogy, a Mermaid diagram, related ideas, links to earlier notes and
  self-check questions. A page number is mapped to its chapter through the table of contents. The AI is told it
  hasn't read the book (no quotes, no "the author says"), and every note says what it was based on. Background jobs
  retry patiently through Gemini's free-tier overloads; `POST /notes/:id/generate` retries or rewrites. Notes left
  unfinished by a server restart are reported as failed after 8 minutes, so they can be retried.

- **Note organizing** (`notes/notes-ai.service.ts`): Gemini tidies a raw note into a suggestion — title, cleaned-up
  text, type, tags, and optional general background kept separately. It never adds ideas to the note, never answers a
  question inside it, and background that claims to know what the book or author says is dropped in code. The reader
  keeps, edits or dismisses it; editing the raw note clears a stale AI version.
- **Book context** (`ai/book-lookup.service.ts`): facts (pages, ISBN, cover) come from Google Books, falling back to
  Open Library (Google Books rate-limits keyless calls). The table of contents comes only from a published source —
  Open Library edition records — never written by the AI; unreliable page numbers are dropped. Gemini then writes a
  description, category and topics using only the gathered text (catalogue description, Open Library, Wikipedia).
  If the key includes Google Search grounding, it's also used to look for contents; free keys usually don't have it.
- Gemini's free tier is often overloaded (503): each call retries once, then tries `GEMINI_FALLBACK_MODELS`.

### Gemini (free)

Create a key at https://aistudio.google.com/apikey and set `GEMINI_API_KEY`. `GEMINI_MODEL` picks the model
(default `gemini-3.5-flash-lite`); check AI Studio for which models your free tier currently includes.
