import { createClient } from "jsr:@supabase/supabase-js@2";

const MODEL = "gemini-3.5-flash-lite";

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
  },
  required: ["summary","people","places","projects","topics","mood","energy","decisions","tasks","open_loops"],
};

async function extractOne(sb: any, entry: any) {
  const prompt = `Extract structured data from this personal journal entry dated ${entry.entry_date}.
Rules:
- Only include facts actually stated. Never invent people, places or tasks.
- people: names of people mentioned. places: locations mentioned.
- projects: named projects/workstreams. topics: 2-5 short topic tags.
- mood: one or two words. energy: 1 (drained) to 5 (buzzing), infer from tone.
- decisions: choices the writer made. tasks: explicit things to do later.
- open_loops: unresolved questions, worries, or things awaiting someone/something.
- summary: 1-2 sentences, third person.
- The entry may mix English and Hindi (Hinglish). Extract in English.

Entry:
${entry.transcript}`;

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": Deno.env.get("GEMINI_API_KEY")!,
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: "application/json",
          responseSchema: schema,
          temperature: 0.2,
        },
      }),
    },
  );
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${await res.text()}`);

  const data = await res.json();
  if (!data.candidates?.[0]?.content?.parts) {
    throw new Error("Gemini returned no candidates: " + JSON.stringify(data).slice(0, 500));
  }
  const text = data.candidates[0].content.parts.map((p: any) => p.text ?? "").join("");
  const x = JSON.parse(text);
  x.energy = Math.min(5, Math.max(1, x.energy || 3));

  const { error: upErr } = await sb
    .from("extractions")
    .upsert({ entry_id: entry.id, ...x, model: MODEL }, { onConflict: "entry_id" });
  if (upErr) throw upErr;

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

    if (body.backfill) {
      const { data: entries } = await sb
        .from("journal_entries")
        .select("id, entry_date, transcript")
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
      .select("id, entry_date, transcript")
      .eq("id", body.entry_id)
      .single();
    if (error) throw error;
    if (!entry.transcript) return Response.json({ skipped: "no transcript" }, { headers: corsHeaders });
    const x = await extractOne(sb, entry);
    return Response.json({ ok: true, extraction: x }, { headers: corsHeaders });
  } catch (e) {
    console.error("extract-entry failed:", e);
    return Response.json({ error: String(e) }, { status: 500, headers: corsHeaders });
  }
});
