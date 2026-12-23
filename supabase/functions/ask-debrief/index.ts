import { createClient } from "jsr:@supabase/supabase-js@2";

const MODELS = ["gemini-3.5-flash-lite", "gemini-2.5-flash"];
const EMBED_MODEL = "gemini-embedding-2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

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
      if (!data.candidates?.length) throw new Error("Gemini returned no candidates");
      console.log("served by", model);
      return data.candidates[0].content.parts.map((p: any) => p.text ?? "").join("");
    } catch (e) {
      console.error(model, "failed, trying next:", e);
      lastErr = e as Error;
    }
  }
  throw lastErr;
}

async function embedQuery(text: string) {
  const res = await fetchWithRetry(
    `https://generativelanguage.googleapis.com/v1beta/models/${EMBED_MODEL}:embedContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": Deno.env.get("GEMINI_API_KEY")!,
      },
      body: JSON.stringify({
        content: { parts: [{ text: "task: search result | query: " + text }] },
        embedContentConfig: { outputDimensionality: 768 },
      }),
    },
  );
  const data = await res.json();
  return data.embedding.values as number[];
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const { question, previous } = await req.json();
    if (!question) throw new Error("question required");

    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

    const prevParseContext = previous?.question
      ? `Previous question: ${previous.question}\nIf the new question is a follow-up (e.g. "what about September?", "tell me more"), rewrite search_query using the previous question's topic.\n`
      : "";

    // 1. Parse: search query + optional date range
    const parsed = JSON.parse(await gemini({
      contents: [{ parts: [{ text:
        `Today is ${today}. Parse this question about a personal journal.
${prevParseContext}Return search_query (the topic to search, without date words),
date_from and date_to as YYYY-MM-DD or null if no time range is implied.
"last week" = the 7 days before today. "in August" = that month, most recent occurrence.
Question: ${question}` }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: {
          type: "OBJECT",
          properties: {
            search_query: { type: "STRING" },
            date_from: { type: "STRING", nullable: true },
            date_to: { type: "STRING", nullable: true },
          },
          required: ["search_query", "date_from", "date_to"],
        },
        temperature: 0,
      },
    }));

    // 2. Retrieve
    const sb = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    const vec = await embedQuery(parsed.search_query);
    const { data: rows, error } = await sb.rpc("match_entries", {
      query_embedding: `[${vec.join(",")}]`,
      match_count: 8,
      date_from: parsed.date_from,
      date_to: parsed.date_to,
    });
    if (error) throw error;

    if (!rows || rows.length === 0) {
      return Response.json(
        { answer: "I couldn't find any journal entries about that.", sources: [], parsed },
        { headers: corsHeaders },
      );
    }

    // 3. Answer with citations
    const context = rows.map((r: any) =>
      `[${r.entry_date}] ${r.summary ?? ""}\n${r.transcript ?? ""}`
    ).join("\n\n---\n\n");

    const prevAnswerContext = previous?.question && previous?.answer
      ? `Previous Q: ${previous.question}\nPrevious A: ${previous.answer}\n\n`
      : "";

    const REFUSAL_TEXT = "I couldn't find any journal entries about that.";
    const answer = (await gemini({
      contents: [{ parts: [{ text:
        `Answer the question using ONLY the journal entries below.
Cite every claim with its entry date like [2026-08-19].
If the entries do not answer the question, reply exactly: ${REFUSAL_TEXT}
Be concise and specific.
Today is ${today}.

${prevAnswerContext}Question: ${question}

Entries:
${context}` }] }],
      generationConfig: { temperature: 0.2 },
    })).trim();

    const isRefusal = answer === REFUSAL_TEXT;

    return Response.json({
      answer,
      parsed,
      sources: isRefusal ? [] : rows.map((r: any) => ({
        entry_id: r.entry_id,
        entry_date: r.entry_date,
        summary: r.summary,
        similarity: r.similarity,
      })),
    }, { headers: corsHeaders });
  } catch (e) {
    console.error("ask-debrief failed:", e);
    const msg = e instanceof Error ? e.message : JSON.stringify(e);
    return Response.json({ error: msg }, { status: 500, headers: corsHeaders });
  }
});
