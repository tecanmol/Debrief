# Debrief — a voice journal that remembers

**Live:** [debrief.localplayer.dev](https://debrief.localplayer.dev)

Debrief is a personal AI voice journal. I talk through my day (or type, or attach
photos); Debrief transcribes it, extracts the people/places/projects/topics, mood,
energy, decisions and open loops, embeds it for semantic search, and lets me ask
questions about my own past days — with citations back to the exact entries.

It started as a single-file voice log. This version adds a full AI pipeline:
multimodal extraction, hybrid retrieval RAG, a knowledge graph of my days, and
proactive awareness (open-loop nudges, weekly auto-debrief).

![Today view](docs/today.png)
![Map — Cosmos mode](docs/cosmos.png)

## Features

- **Capture** — voice recording with live speech-to-text preview, typed entries,
  photo attachments (compressed in-browser, private storage, signed URLs).
  Installable PWA with home-screen shortcuts (Record / Ask) and deep links.
- **Multimodal extraction** — every entry is processed by an Edge Function:
  Gemini transcribes the audio (Hinglish preserved), captions + OCRs photos,
  and extracts summary, people, places, projects, topics, mood, energy (1–5),
  decisions, tasks and open loops as structured JSON.
- **Ask Debrief (RAG)** — questions are parsed for date ranges, embedded, and
  matched with pgvector cosine search filtered by date (hybrid retrieval).
  Answers use only retrieved entries and cite entry dates; source chips jump
  to the entry in the log. No-answer questions are refused, not hallucinated.
- **Map of my days** — knowledge graph of entities (co-occurrence edges) in two
  modes: Readable (labelled, zoom-revealed tags) and Cosmos (entry stars +
  glowing hubs). Plus a 26-week energy heatmap.
- **Open loops** — unresolved threads tracked with open/done/dismissed status;
  the oldest loop rides along in the daily ntfy reminder.
- **Weekly auto-debrief** — every Sunday, a GitHub Actions job summarises the
  week's entries, energy pattern and loop changes, pushed via ntfy.
- **Evals** — a question set with expected entry dates scores retrieval hit
  rate, citation presence and refusal behaviour. Starter set: retrieval 8/8,
  citations 8/8, refusals 3/3.

## Architecture

```mermaid
flowchart LR
    A[PWA<br/>vanilla HTML/CSS/JS<br/>GitHub Pages] -->|save entry| B[(Supabase Postgres<br/>journal_entries)]
    A -->|audio / photos| C[(Supabase Storage<br/>private buckets)]
    A -->|invoke| D[Edge Function<br/>extract-entry]
    D -->|audio + images + text| E[Gemini Flash-Lite<br/>structured JSON]
    D --> F[(extractions<br/>+ open_loops)]
    D -->|embed summary+transcript+entities| G[gemini-embedding-2<br/>768-dim]
    G --> H[(pgvector HNSW index)]
    A -->|question| I[Edge Function<br/>ask-debrief]
    I -->|parse dates| E
    I -->|embed query| G
    I -->|match_entries RPC<br/>date filter + cosine| H
    I -->|answer with citations| A
    J[GitHub Actions<br/>countdown.py / weekly.py] -->|ntfy| K[Phone]
    J --> B
```

Design choices worth noting:

- **API keys never touch the browser.** All LLM/embedding calls run in Supabase
  Edge Functions; the frontend holds only a publishable key entered by the user.
- **Hybrid retrieval, not pure vector search.** "What was I learning in August?"
  needs a date filter *and* semantic ranking; the RPC does both.
- **Enriched embedding documents.** Entries are embedded as
  summary + transcript + entities + photo captions, not raw transcript alone —
  Hinglish entries stay findable in English.
- **AI is an enhancement, never a dependency.** Extraction is fire-and-forget;
  if Gemini is down, the entry still saves. Backfill modes re-process stragglers
  idempotently.
- **Private by default.** Audio/photo buckets are private with 1-hour signed
  URLs; notification topics are random and held only in secrets.

## Stack

Vanilla HTML/CSS/JS (no framework, no build step) · Supabase (Postgres,
pgvector, Storage, Edge Functions/Deno) · Gemini Flash-Lite + gemini-embedding-2 ·
vis-network · GitHub Pages + GitHub Actions · ntfy

## Run your own

1. Create a Supabase project; enable the `vector` extension.
2. Create tables `journal_entries`, `entry_images`, `extractions`, `open_loops`
   and private buckets `voice-notes`, `entry-images` (schema in `supabase/`).
3. Deploy Edge Functions: `supabase functions deploy extract-entry ask-debrief`
   and set the `GEMINI_API_KEY` secret.
4. Serve the static files anywhere (GitHub Pages works); open the app and enter
   your Supabase URL + publishable key in settings.
5. Optional: set GitHub secrets (`NTFY_TOPIC`, `SUPABASE_URL`,
   `SUPABASE_ANON_KEY`, `GEMINI_API_KEY`) for reminders + weekly debrief.

## Roadmap

- Entity merging (Krish = Krish Patil) and extraction prompt tightening
- Eval set expansion (30+ questions) with similarity logging
- Real auth (Supabase Auth + per-user RLS) replacing anon policies
- Share-target photo capture, offline queue, native Android record widget

---

Built by [Anmol Pandey](https://anmol.is-a.dev) — BE AI & ML, Mumbai.


Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot8813486854:AAGTBm9TQMh4XMJ3r7HfQdsYdfQSCCHITdA/setWebhook" -ContentType "application/json" -Body '{"url":"https://yuvzhcpxkelwdadohjma.supabase.co/functions/v1/telegram-bot","secret_token":"anmol_debrief_app"}'