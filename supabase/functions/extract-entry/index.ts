import { createClient } from "jsr:@supabase/supabase-js@2";

const MODELS = ["gemini-3.5-flash-lite", "gemini-2.5-flash"];
const EMBED_MODEL = "gemini-embedding-2";
const EMBED_DIM = 768;

async function fetchWithRetry(url: string, init: RequestInit, tries = 4) {
  let lastErr: Error | null = null;
  for (let i = 0; i < tries; i++) {
    const res = await fetch(url, init);
    if (res.ok) return res;
    const text = await res.text();
    lastErr = new Error(`Gemini ${res.status}: ${text}`);
    if (![429, 500, 503].includes(res.status)) throw lastErr;
    const wait = 1000 * 2 ** i + Math.random() * 500;
    console.log(`retry ${i + 1} after ${Math.round(wait)}ms (status ${res.status})`);
    await new Promise((r) => setTimeout(r, wait));
  }
  throw lastErr;
}

async function gemini(body: any) {
  let lastErr: Error | null = null;
  for (const model of MODELS) {
    try {
      const res = await fetchWithRetry(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": Deno.env.get("GEMINI_API_KEY")!,
          },
          body: JSON.stringify(body),
        },
        2, // two tries per model, then fall through
      );
      const data = await res.json();
      if (!data.candidates?.[0]?.content?.parts) {
        throw new Error("Gemini returned no candidates: " + JSON.stringify(data).slice(0, 500));
      }
      console.log("served by", model);
      return {
        model,
        text: data.candidates[0].content.parts.map((p: any) => p.text ?? "").join(""),
      };
    } catch (e) {
      console.error(model, "failed, trying next:", e);
      lastErr = e as Error;
    }
  }
  throw lastErr;
}

async function embedText(text: string, kind: "document" | "query") {
  const prefix = kind === "document"
    ? "title: none | text: "
    : "task: search result | query: ";
  const res = await fetchWithRetry(
    `https://generativelanguage.googleapis.com/v1beta/models/${EMBED_MODEL}:embedContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": Deno.env.get("GEMINI_API_KEY")!,
      },
      body: JSON.stringify({
        content: { parts: [{ text: prefix + text }] },
        embedContentConfig: { outputDimensionality: EMBED_DIM },
      }),
    },
  );
  const data = await res.json();
  return data.embedding.values as number[];
}

function docTextFor(entry: any, x: any) {
  return [
    `Date: ${entry.entry_date}`,
    x.summary,
    entry.transcript,
    x.people?.length ? `People: ${x.people.join(", ")}` : "",
    x.places?.length ? `Places: ${x.places.join(", ")}` : "",
    x.projects?.length ? `Projects: ${x.projects.join(", ")}` : "",
    x.topics?.length ? `Topics: ${x.topics.join(", ")}` : "",
    x.open_loops?.length ? `Open loops: ${x.open_loops.join("; ")}` : "",
  ].filter(Boolean).join("\n");
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const schema = {
  type: "OBJECT",
  properties: {
    summary: { type: "STRING" },
    people: { type: "ARRAY", items: { type: "STRING" } },
    places: { type: "ARRAY", items: { type: "STRING" } },
    projects: { type: "ARRAY", items: { type: "STRING" } },
    topics: { type: "ARRAY", items: { type: "STRING" } },
    mood: { type: "STRING" },
    energy: { type: "INTEGER" },
    decisions: { type: "ARRAY", items: { type: "STRING" } },
    tasks: { type: "ARRAY", items: { type: "STRING" } },
    open_loops: { type: "ARRAY", items: { type: "STRING" } },
    images: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          caption: { type: "STRING" },
          ocr_text: { type: "STRING" },
          tags: { type: "ARRAY", items: { type: "STRING" } },
        },
        required: ["caption", "ocr_text", "tags"],
      },
    },
    audio_transcript: { type: "STRING" },
  },
  required: ["summary","people","places","projects","topics","mood","energy","decisions","tasks","open_loops","images","audio_transcript"],
};

function toBase64(bytes: Uint8Array) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function extractOne(sb: any, entry: any) {
  const { data: imageRows } = await sb
    .from("entry_images")
    .select("id, storage_path")
    .eq("entry_id", entry.id)
    .order("created_at", { ascending: true });

  const imageParts: any[] = [];
  const loadedImages: any[] = [];
  for (const img of imageRows || []) {
    const { data: blob, error: dlErr } = await sb.storage
      .from("entry-images")
      .download(img.storage_path);
    if (dlErr || !blob) { console.error("image download failed", img.storage_path, dlErr); continue; }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    imageParts.push({
      inlineData: { mimeType: blob.type || "image/jpeg", data: toBase64(bytes) },
    });
    loadedImages.push(img);
  }

  const audioParts: any[] = [];
  if (entry.audio_url) {
    const path = entry.audio_url.includes("/voice-notes/")
      ? decodeURIComponent(entry.audio_url.split("/voice-notes/")[1])
      : entry.audio_url;
    if (path) {
      const { data: blob, error: dlErr } = await sb.storage
        .from("voice-notes")
        .download(path);
      if (dlErr || !blob) {
        console.error("audio download failed", path, dlErr);
      } else if (blob.size > 15 * 1024 * 1024) {
        console.error("audio too large for inline, skipping", blob.size);
      } else {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const ext = path.split(".").pop()?.toLowerCase();
        const mimeByExt: Record<string, string> = {
          webm: "audio/webm", mp3: "audio/mp3", wav: "audio/wav",
          m4a: "audio/mp4", mp4: "audio/mp4", ogg: "audio/ogg",
        };
        const mimeType = (blob.type || "").split(";")[0] || mimeByExt[ext || ""] || "audio/webm";
        console.log("audio", path, blob.type, blob.size, "->", mimeType);
        audioParts.push({
          inlineData: { mimeType, data: toBase64(bytes) },
        });
      }
    }
  }

  const prompt = `Extract structured data from this personal journal entry dated ${entry.entry_date}.
Rules:
- Only include facts actually stated. Never invent people, places or tasks.
- people: real named people mentioned. NEVER include Anmol himself.
- places: locations mentioned.
- projects: only named projects/products (e.g. MedGuard, Debrief, MunshiLM).
  Never generic labels like "Agent", "demo", "slides", "project".
- topics: specific searchable subjects (e.g. "LangChain", "logistic regression").
  Never generic words like "learning", "work", "college", "AI", "demo", "slides".
  Maximum 5 topics.
- Use canonical names: "Krish Patil" not "Krish" when the full name is known
  from context; otherwise keep as stated.
- mood: one or two words. energy: 1 (drained) to 5 (buzzing), infer from tone.
- decisions: choices Anmol made. tasks: explicit things to do later.
- open_loops: unresolved questions, worries, or things awaiting someone/something.
- summary: 1-2 sentences, third person. The journal belongs to Anmol;
  always refer to him as "Anmol", never "the writer", "the author", or "the user".
- The entry may mix English and Hindi (Hinglish). Extract in English.
- ${imageParts.length} image(s) are attached in order. For each, fill images[] in the same order:
  caption = what the image shows, ocr_text = any visible text verbatim ("" if none),
  tags = 2-5 short tags. Use image content in summary/people/places/topics too.
  If no images are attached, images = [].
- If audio is attached, audio_transcript = verbatim transcription of the speech,
  preserving the original language mix (Hinglish stays Hinglish, Roman script).
  Treat the audio as the primary source; the typed/browser transcript below may
  contain speech-recognition errors. If no audio, audio_transcript = "".

Entry:
${entry.transcript || ""}`;

  const { text, model: usedModel } = await gemini({
    contents: [{ parts: [{ text: prompt }, ...imageParts, ...audioParts] }],
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema: schema,
      temperature: 0.2,
    },
  });
  const x = JSON.parse(text);
  x.energy = Math.min(5, Math.max(1, x.energy || 3));

  const imageResults = x.images || [];
  delete x.images;
  for (let i = 0; i < Math.min(imageResults.length, loadedImages.length); i++) {
    const { error: imgUpErr } = await sb.from("entry_images")
      .update({
        caption: imageResults[i].caption,
        ocr_text: imageResults[i].ocr_text,
        tags: imageResults[i].tags,
      })
      .eq("id", loadedImages[i].id);
    if (imgUpErr) console.error("image extraction update failed", loadedImages[i].id, imgUpErr);
  }

  const audioTranscript = x.audio_transcript || "";
  delete x.audio_transcript;
  if (audioTranscript) {
    const { error: audUpErr } = await sb.from("journal_entries")
      .update({ audio_transcript: audioTranscript })
      .eq("id", entry.id);
    if (audUpErr) console.error("audio_transcript update failed", entry.id, audUpErr);
    entry.transcript = audioTranscript;
  }

  const { error: upErr } = await sb
    .from("extractions")
    .upsert({ entry_id: entry.id, ...x, model: usedModel }, { onConflict: "entry_id" });
  if (upErr) throw upErr;

  if (x.open_loops?.length) {
    const { error: loopErr } = await sb.from("open_loops").upsert(
      x.open_loops.map((t: string) => ({ entry_id: entry.id, text: t })),
      { onConflict: "entry_id,text", ignoreDuplicates: true },
    );
    if (loopErr) console.error("open_loops upsert failed", entry.id, loopErr);
  }

  try {
    const captionText = imageResults
      .map((r: any) => `Photo: ${r.caption}${r.ocr_text ? ` ${r.ocr_text}` : ""}`)
      .join("\n");
    const docText = captionText ? `${docTextFor(entry, x)}\n${captionText}` : docTextFor(entry, x);
    const vec = await embedText(docText, "document");
    const { error: embErr } = await sb
      .from("extractions")
      .update({ embedding: vec, embedding_model: EMBED_MODEL })
      .eq("entry_id", entry.id);
    if (embErr) throw embErr;
  } catch (e) {
    console.error("embedding failed (extraction kept):", entry.id, e);
  }

  return x;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const body = await req.json();
    const sb = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    if (body.backfill_audio) {
      const { data: rows } = await sb
        .from("journal_entries")
        .select("id, entry_date, transcript, audio_url")
        .not("audio_url", "is", null)
        .is("audio_transcript", null)
        .order("created_at", { ascending: true })
        .limit(10);
      let ok = 0, failed = 0;
      for (const entry of rows || []) {
        try {
          await extractOne(sb, entry);
          ok++;
        } catch (e) { console.error("audio backfill failed", entry.id, e); failed++; }
        await new Promise(r => setTimeout(r, 1000));
      }
      const { count } = await sb
        .from("journal_entries")
        .select("*", { count: "exact", head: true })
        .not("audio_url", "is", null)
        .is("audio_transcript", null);
      return Response.json({ processed: ok, failed, remaining: count ?? 0 }, { headers: corsHeaders });
    }

    if (body.backfill_captions) {
      const { data: imgRows } = await sb
        .from("entry_images")
        .select("entry_id")
        .is("caption", null);
      const entryIds = [...new Set((imgRows || []).map((r: any) => r.entry_id))].slice(0, 10);
      let ok = 0, failed = 0;
      for (const id of entryIds) {
        try {
          const { data: entry, error } = await sb
            .from("journal_entries")
            .select("id, entry_date, transcript, audio_url")
            .eq("id", id)
            .single();
          if (error) throw error;
          await extractOne(sb, entry);
          ok++;
        } catch (e) { console.error("caption backfill failed", id, e); failed++; }
        await new Promise(r => setTimeout(r, 1000));
      }
      const { count } = await sb
        .from("entry_images")
        .select("*", { count: "exact", head: true })
        .is("caption", null);
      return Response.json({ processed: ok, failed, remaining_images: count ?? 0 }, { headers: corsHeaders });
    }

    if (body.backfill_embeddings) {
      const { data: rows } = await sb
        .from("extractions")
        .select("*, journal_entries(entry_date, transcript)")
        .is("embedding", null)
        .limit(15);
      let ok = 0, failed = 0;
      for (const row of rows || []) {
        try {
          const entry = { entry_date: row.journal_entries.entry_date, transcript: row.journal_entries.transcript };
          const vec = await embedText(docTextFor(entry, row), "document");
          const { error } = await sb
            .from("extractions")
            .update({ embedding: vec, embedding_model: EMBED_MODEL })
            .eq("entry_id", row.entry_id);
          if (error) throw error;
          ok++;
        } catch (e) { console.error("embed backfill failed", row.entry_id, e); failed++; }
        await new Promise(r => setTimeout(r, 500));
      }
      const { count } = await sb
        .from("extractions")
        .select("*", { count: "exact", head: true })
        .is("embedding", null);
      return Response.json({ processed: ok, failed, remaining: count ?? 0 }, { headers: corsHeaders });
    }

    if (body.backfill) {
      const { data: entries } = await sb
        .from("journal_entries")
        .select("id, entry_date, transcript, audio_url")
        .not("transcript", "is", null)
        .order("created_at", { ascending: true });
      const { data: done } = await sb.from("extractions").select("entry_id");
      const doneIds = new Set((done || []).map((r: any) => r.entry_id));
      const todo = (entries || []).filter((e: any) => !doneIds.has(e.id));
      const batch = todo.slice(0, 15);
      let ok = 0, failed = 0;
      for (const entry of batch) {
        try { await extractOne(sb, entry); ok++; }
        catch (e) {
          await new Promise(r => setTimeout(r, 3000));
          try { await extractOne(sb, entry); ok++; }
          catch (e2) { console.error("backfill failed", entry.id, e2); failed++; }
        }
        await new Promise(r => setTimeout(r, 1000));
      }
      return Response.json(
        { processed: ok, failed, remaining: todo.length - batch.length },
        { headers: corsHeaders },
      );
    }

    const { data: entry, error } = await sb
      .from("journal_entries")
      .select("id, entry_date, transcript, audio_url")
      .eq("id", body.entry_id)
      .single();
    if (error) throw error;
    if (!entry.transcript && !entry.audio_url) {
      const { count } = await sb
        .from("entry_images")
        .select("*", { count: "exact", head: true })
        .eq("entry_id", entry.id);
      if (!count) {
        return Response.json({ skipped: "no transcript, audio, or images" }, { headers: corsHeaders });
      }
    }
    const x = await extractOne(sb, entry);
    return Response.json({ ok: true, extraction: x }, { headers: corsHeaders });
  } catch (e) {
    console.error("extract-entry failed:", e);
    const msg = e instanceof Error ? e.message : JSON.stringify(e);
    return Response.json({ error: msg }, { status: 500, headers: corsHeaders });
  }
});
