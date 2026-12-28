import { createClient } from "jsr:@supabase/supabase-js@2";

const APP_URL = "https://debrief.localplayer.dev";

function todayIst(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
}

async function sendTelegram(
  token: string,
  chatId: string | number,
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
    console.error("Telegram sendMessage failed:", res.status, await res.text());
  }
}

async function downloadTelegramFile(token: string, fileId: string) {
  const metaRes = await fetch(
    `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`,
  );
  if (!metaRes.ok) throw new Error(`getFile ${metaRes.status}: ${await metaRes.text()}`);
  const meta = await metaRes.json();
  const filePath = meta?.result?.file_path;
  if (!filePath) throw new Error("Telegram getFile returned no file_path");

  const fileRes = await fetch(`https://api.telegram.org/file/bot${token}/${filePath}`);
  if (!fileRes.ok) throw new Error(`file download ${fileRes.status}`);
  const bytes = new Uint8Array(await fileRes.arrayBuffer());
  const ext = filePath.split(".").pop()?.toLowerCase() || "bin";
  return { bytes, ext, filePath };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return new Response("OK", { status: 200 });
  }

  const token = Deno.env.get("TELEGRAM_BOT_TOKEN");
  const allowedChatId = Deno.env.get("TELEGRAM_CHAT_ID");
  const webhookSecret = Deno.env.get("TELEGRAM_WEBHOOK_SECRET");

  if (!token) {
    console.error("TELEGRAM_BOT_TOKEN not set");
    return new Response("Server misconfigured", { status: 500 });
  }

  // Optional webhook secret header verification
  if (webhookSecret) {
    const headerSecret = req.headers.get("x-telegram-bot-api-secret-token");
    if (headerSecret !== webhookSecret) {
      return new Response("Forbidden", { status: 403 });
    }
  }

  try {
    const update = await req.json();
    const msg = update.message || update.edited_message;
    if (!msg) return Response.json({ ok: true });

    const chatId = String(msg.chat?.id ?? "");
    if (!chatId) return Response.json({ ok: true });

    // If TELEGRAM_CHAT_ID is set, only allow your private chat.
    // (During initial setup, before setting TELEGRAM_CHAT_ID, /start replies with your chat ID.)
    if (allowedChatId && chatId !== allowedChatId) {
      console.warn("Ignored message from unauthorized chat:", chatId);
      return Response.json({ ok: true });
    }

    const text = (msg.text || msg.caption || "").trim();

    if (text === "/start" || text === "/id") {
      await sendTelegram(
        token,
        chatId,
        `Hey! Your Debrief bot is ready.\n\nYour chat ID: ${chatId}\n\nSend me text, a voice note, or a photo anytime to log an entry straight into Debrief.`,
        [
          [
            { text: "🎙 Record in app", url: `${APP_URL}/?action=record#today` },
            { text: "Open Debrief", url: `${APP_URL}/#today` },
          ],
        ],
      );
      return Response.json({ ok: true });
    }

    if (text === "/open") {
      await sendTelegram(token, chatId, "Open Debrief:", [
        [
          { text: "Today", url: `${APP_URL}/#today` },
          { text: "Ask", url: `${APP_URL}/#ask` },
        ],
        [
          { text: "Map", url: `${APP_URL}/#map` },
          { text: "Log", url: `${APP_URL}/#log` },
        ],
      ]);
      return Response.json({ ok: true });
    }

    const sb = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    if (text === "/loops") {
      const { data: loops } = await sb
        .from("open_loops")
        .select("text, journal_entries(entry_date)")
        .eq("status", "open")
        .order("created_at", { ascending: true })
        .limit(10);
      const reply = loops?.length
        ? `Open loops (${loops.length}):\n` +
          loops
            .map((l: any) => `• ${l.text} [${l.journal_entries?.entry_date || ""}]`)
            .join("\n")
        : "All clear — no open loops right now.";
      await sendTelegram(token, chatId, reply, [
        [{ text: "Open Debrief", url: `${APP_URL}/#today` }],
      ]);
      return Response.json({ ok: true });
    }

    // Determine incoming media
    const voice = msg.voice || msg.audio;
    const photos = msg.photo || [];
    const largestPhoto = photos.length ? photos[photos.length - 1] : null;
    const imageDoc =
      !largestPhoto && msg.document?.mime_type?.startsWith("image/")
        ? msg.document
        : null;
    const hasImage = !!(largestPhoto || imageDoc);

    if (!text && !voice && !hasImage) {
      await sendTelegram(
        token,
        chatId,
        "Send me text, a voice note, or a photo to save a journal entry — or /open for quick links.",
      );
      return Response.json({ ok: true });
    }

    // Only allow writes once TELEGRAM_CHAT_ID is locked down
    if (!allowedChatId) {
      await sendTelegram(
        token,
        chatId,
        `Almost ready! First set TELEGRAM_CHAT_ID=${chatId} in Supabase secrets, then send entries here.`,
      );
      return Response.json({ ok: true });
    }

    const entryDate = todayIst();
    let audioUrl: string | null = null;
    if (voice) {
      const { bytes, ext } = await downloadTelegramFile(token, voice.file_id);
      const mimeByExt: Record<string, string> = {
        oga: "audio/ogg",
        ogg: "audio/ogg",
        mp3: "audio/mp3",
        m4a: "audio/mp4",
        mp4: "audio/mp4",
        wav: "audio/wav",
        webm: "audio/webm",
      };
      const mime = voice.mime_type || mimeByExt[ext] || "audio/ogg";
      const storageExt = ext === "oga" ? "ogg" : ext;
      const filename = `${new Date().toISOString().replace(/[:.]/g, "-")}.${storageExt}`;
      const { error: upErr } = await sb.storage
        .from("voice-notes")
        .upload(filename, bytes, { contentType: mime });
      if (upErr) throw upErr;
      audioUrl = filename;
    }

    const { data: entry, error: insErr } = await sb
      .from("journal_entries")
      .insert({
        entry_date: entryDate,
        transcript: text || null,
        audio_url: audioUrl,
      })
      .select("id")
      .single();
    if (insErr) throw insErr;

    if (hasImage) {
      const imgFile = largestPhoto || imageDoc;
      const { bytes, ext } = await downloadTelegramFile(token, imgFile.file_id);
      const safeExt = ["jpg", "jpeg", "png", "webp"].includes(ext) ? ext : "jpg";
      const mime = imageDoc?.mime_type || (safeExt === "png" ? "image/png" : safeExt === "webp" ? "image/webp" : "image/jpeg");
      const path = `${entry.id}/${crypto.randomUUID()}.${safeExt}`;
      const { error: imgUpErr } = await sb.storage
        .from("entry-images")
        .upload(path, bytes, { contentType: mime });
      if (imgUpErr) throw imgUpErr;
      const { error: rowErr } = await sb
        .from("entry_images")
        .insert({ entry_id: entry.id, storage_path: path });
      if (rowErr) throw rowErr;
    }

    // Trigger multimodal extraction (transcription, captioning, summary, loops, embedding)
    sb.functions
      .invoke("extract-entry", { body: { entry_id: entry.id } })
      .catch((e: unknown) => console.error("extract-entry invoke failed:", e));

    const kinds = [
      text ? "text" : "",
      voice ? "voice" : "",
      hasImage ? "photo" : "",
    ].filter(Boolean).join(" + ");

    await sendTelegram(
      token,
      chatId,
      `Saved (${kinds}) for ${entryDate}. Extraction is running in the background.`,
      [
        [
          { text: "View Log", url: `${APP_URL}/#log` },
          { text: "Open Debrief", url: `${APP_URL}/#today` },
        ],
      ],
    );

    return Response.json({ ok: true, entry_id: entry.id });
  } catch (e) {
    console.error("telegram-bot failed:", e);
    return Response.json({ ok: true }); // always 200 so Telegram doesn't spam retries
  }
});
