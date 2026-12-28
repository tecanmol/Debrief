import { createClient } from "jsr:@supabase/supabase-js@2";

const MODELS = ["gemini-3.5-flash-lite", "gemini-2.5-flash"];
const APP_URL = "https://debrief.localplayer.dev";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function todayIst(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
}

function addDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function daysUntilMonthEnd(isoDate: string): { daysLeft: number; targetStr: string } {
  const [y, m, d] = isoDate.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const monthName = new Date(Date.UTC(y, m - 1, lastDay)).toLocaleDateString("en-US", {
    month: "long",
    timeZone: "UTC",
  });
  return { daysLeft: lastDay - d, targetStr: `${monthName} ${lastDay}` };
}

async function sendTelegram(
  token: string,
  chatId: string,
  text: string,
  buttons: Array<Array<{ text: string; url: string }>> = [],
) {
  const payload: Record<string, unknown> = {
    chat_id: chatId,
    text,
    disable_web_page_preview: true,
  };
  if (buttons.length) {
    payload.reply_markup = { inline_keyboard: buttons };
  }
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Telegram ${res.status}: ${await res.text()}`);
  }
}

async function fetchWithRetry(url: string, init: RequestInit, tries = 2) {
  let lastErr: Error | null = null;
  for (let i = 0; i < tries; i++) {
    const res = await fetch(url, init);
    if (res.ok) return res;
    const text = await res.text();
    lastErr = new Error(`Gemini ${res.status}: ${text}`);
    if (![429, 500, 503].includes(res.status)) throw lastErr;
    const wait = 1000 * 2 ** i + Math.random() * 500;
    await new Promise((r) => setTimeout(r, wait));
  }
  throw lastErr;
}

async function geminiText(prompt: string): Promise<string> {
  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) throw new Error("GEMINI_API_KEY is not set");

  let lastErr: Error | null = null;
  for (const model of MODELS) {
    try {
      const res = await fetchWithRetry(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.3 },
          }),
        },
        2,
      );
      const data = await res.json();
      const text = data.candidates?.[0]?.content?.parts
        ?.map((p: any) => p.text ?? "")
        .join("")
        .trim();
      if (!text) throw new Error("Gemini returned no text");
      console.log("weekly served by", model);
      return text;
    } catch (e) {
      console.error(model, "failed, trying next:", e);
      lastErr = e as Error;
    }
  }
  throw lastErr;
}

async function sendDaily(sb: any, token: string, chatId: string) {
  const today = todayIst();
  const twoDaysAgo = addDays(today, -2);
  const yesterday = addDays(today, -1);
  const { daysLeft, targetStr } = daysUntilMonthEnd(today);

  let message = "What did you do today??";

  // Only include items mentioned 1–2 days prior
  const { data: loops, error: loopErr } = await sb
    .from("open_loops")
    .select("text, created_at, journal_entries!inner(entry_date)")
    .eq("status", "open")
    .gte("journal_entries.entry_date", twoDaysAgo)
    .lte("journal_entries.entry_date", yesterday)
    .order("created_at", { ascending: true });
  if (loopErr) console.error("open_loops fetch failed:", loopErr);

  if (loops?.length) {
    message = `Still open: ${loops[0].text}\nAny movement today? Record it or just reply here.`;
  } else {
    const { data: recent, error: exErr } = await sb
      .from("extractions")
      .select("summary, journal_entries!inner(entry_date)")
      .gte("journal_entries.entry_date", twoDaysAgo)
      .lte("journal_entries.entry_date", yesterday);
    if (exErr) console.error("recent summary fetch failed:", exErr);

    const sorted = (recent || [])
      .filter((r: any) => r.summary && r.journal_entries?.entry_date)
      .sort((a: any, b: any) =>
        b.journal_entries.entry_date.localeCompare(a.journal_entries.entry_date)
      );
    if (sorted.length) {
      message = `Recently: ${sorted[0].summary}\nWhat happened today? Reply with text, voice, or a photo.`;
    }
  }

  if (daysLeft === 0) {
    message += `\n\nToday is ${targetStr} ⁉️`;
  } else if (daysLeft === 1) {
    message += `\n\n⏳ 1 day left until ${targetStr}!`;
  } else {
    message += `\n\n⏳ ${daysLeft} days left until ${targetStr}!`;
  }

  await sendTelegram(token, chatId, message, [
    [
      { text: "🎙 Record today", url: `${APP_URL}/?action=record#today` },
      { text: "Open Debrief", url: `${APP_URL}/#today` },
    ],
  ]);
  return { mode: "daily", sent: true, today, window: [twoDaysAgo, yesterday] };
}

async function computePatternNote(sb: any): Promise<string> {
  const { data: allRows, error } = await sb
    .from("extractions")
    .select("energy, topics, people, projects");
  if (error || !allRows) {
    console.error("pattern fetch failed:", error);
    return "";
  }
  const groups = new Map<string, number[]>();
  for (const r of allRows) {
    if (r.energy == null) continue;
    const labels = [
      ...(r.topics || []),
      ...(r.people || []),
      ...(r.projects || []),
    ];
    for (const label of labels) {
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label)!.push(r.energy);
    }
  }
  const insights = [...groups.entries()]
    .filter(([, vals]) => vals.length >= 3)
    .map(([label, vals]) => ({
      label,
      avg: vals.reduce((a, b) => a + b, 0) / vals.length,
      n: vals.length,
    }))
    .sort((a, b) => b.avg - a.avg);

  if (!insights.length) return "";
  const top = insights[0];
  const bottom = insights[insights.length - 1];
  const parts = [
    `Computed: energy averages ${top.avg.toFixed(1)}/5 on days mentioning ${top.label} (n=${top.n})`,
  ];
  if (bottom.label !== top.label) {
    parts.push(
      `and ${bottom.avg.toFixed(1)}/5 on days mentioning ${bottom.label} (n=${bottom.n})`,
    );
  }
  return parts.join(" ") + ".";
}

async function sendWeekly(sb: any, token: string, chatId: string) {
  const today = todayIst();
  const since = addDays(today, -7);

  const [exRes, loopsRes, patternNote] = await Promise.all([
    sb
      .from("extractions")
      .select("summary, mood, energy, people, projects, topics, open_loops, journal_entries!inner(entry_date)")
      .gte("journal_entries.entry_date", since),
    sb
      .from("open_loops")
      .select("text, status, created_at, resolved_at")
      .or(`status.eq.open,resolved_at.gte.${since}`),
    computePatternNote(sb),
  ]);

  if (exRes.error) throw exRes.error;
  if (loopsRes.error) throw loopsRes.error;

  const rows = (exRes.data || []).sort((a: any, b: any) =>
    a.journal_entries.entry_date.localeCompare(b.journal_entries.entry_date)
  );
  const loops = loopsRes.data || [];

  let message: string;
  if (!rows.length) {
    message = "No entries this week. One voice note tonight restarts the streak.";
  } else {
    const days = rows
      .map(
        (r: any) =>
          `[${r.journal_entries.entry_date}] energy ${r.energy}/5, ${r.mood}: ${r.summary}`,
      )
      .join("\n");
    const loopLines = loops.length
      ? loops.map((l: any) => `- (${l.status}) ${l.text}`).join("\n")
      : "none";
    const patternBlock = patternNote
      ? `\nPattern data (include one pattern line only if n>=3, state n):\n${patternNote}\n`
      : "";

    const prompt = `Write Anmol's weekly journal debrief from these entries. Under 180 words.
Sections: "This week" (themes, 2-3 sentences), "Energy" (pattern, 1 sentence),
"Loops" (closed vs still open, name the oldest open one), "Next week" (one gentle suggestion).
Only use facts below. Refer to him as Anmol.
${patternBlock}
Entries:
${days}

Open loops:
${loopLines}`;
    message = `Your weekly debrief\n\n${await geminiText(prompt)}`;
  }

  await sendTelegram(token, chatId, message, [
    [
      { text: "Ask Debrief", url: `${APP_URL}/#ask` },
      { text: "Open Log", url: `${APP_URL}/#log` },
    ],
  ]);
  return { mode: "weekly", sent: true, since, entries: rows.length };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const body = await req.json().catch(() => ({}));
    const mode = body.mode || "daily";
    const token = Deno.env.get("TELEGRAM_BOT_TOKEN");
    const chatId = Deno.env.get("TELEGRAM_CHAT_ID");
    if (!token || !chatId) {
      throw new Error("TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID secrets must be set");
    }

    if (mode === "test") {
      await sendTelegram(
        token,
        chatId,
        "✅ Debrief Telegram bot is wired up!\n\nYou can reply right here with text, voice notes, or photos to save entries directly.",
        [
          [
            { text: "🎙 Record today", url: `${APP_URL}/?action=record#today` },
            { text: "Open Debrief", url: `${APP_URL}/#today` },
          ],
        ],
      );
      return Response.json({ mode: "test", sent: true }, { headers: corsHeaders });
    }

    const sb = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    if (mode === "weekly") {
      const result = await sendWeekly(sb, token, chatId);
      return Response.json(result, { headers: corsHeaders });
    }

    const result = await sendDaily(sb, token, chatId);
    return Response.json(result, { headers: corsHeaders });
  } catch (e) {
    console.error("send-reminders failed:", e);
    const msg = e instanceof Error ? e.message : JSON.stringify(e);
    return Response.json({ error: msg }, { status: 500, headers: corsHeaders });
  }
});
