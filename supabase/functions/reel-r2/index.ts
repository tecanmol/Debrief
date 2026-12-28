// S3-compatible presigned URL Edge Function for Backblaze B2 (10 GB free, no card required)
// or Cloudflare R2 (pure Web Crypto AWS SigV4 — zero SDK bloat).
//
// Required Supabase secrets for Backblaze B2:
//   B2_KEY_ID      (Application Key ID)
//   B2_APP_KEY     (Application Key)
//   B2_BUCKET      (bucket name, e.g. debrief-reel)
//   B2_ENDPOINT    (e.g. s3.us-west-004.backblazeb2.com — from bucket details page)
//   B2_REGION      (optional; auto-parsed from B2_ENDPOINT if omitted, e.g. us-west-004)

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const encoder = new TextEncoder();

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(data: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", encoder.encode(data)));
}

async function hmac(key: ArrayBuffer | Uint8Array, msg: string): Promise<ArrayBuffer> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(msg));
}

async function signingKey(secret: string, dateStamp: string, region: string, service: string) {
  const kDate = await hmac(encoder.encode("AWS4" + secret), dateStamp);
  const kRegion = await hmac(kDate, region);
  const kService = await hmac(kRegion, service);
  return hmac(kService, "aws4_request");
}

function encodeS3Path(key: string): string {
  return key.split("/").map((seg) => encodeURIComponent(seg)).join("/");
}

async function presignS3Url(opts: {
  method: "GET" | "PUT" | "DELETE";
  key: string;
  expiresSec: number;
  host: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
}): Promise<string> {
  const service = "s3";
  const canonicalUri = `/${opts.bucket}/${encodeS3Path(opts.key)}`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${opts.region}/${service}/aws4_request`;

  const params = new URLSearchParams({
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${opts.accessKeyId}/${credentialScope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(opts.expiresSec),
    "X-Amz-SignedHeaders": "host",
  });
  params.sort();
  const canonicalQuery = params.toString().replace(/\+/g, "%20");

  const canonicalRequest = [
    opts.method,
    canonicalUri,
    canonicalQuery,
    `host:${opts.host}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join("\n");

  const kSigning = await signingKey(opts.secretAccessKey, dateStamp, opts.region, service);
  const signature = toHex(await hmac(kSigning, stringToSign));

  return `https://${opts.host}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

function getStorageConfig() {
  // Prefer Backblaze B2 secrets (no credit card required)
  const b2KeyId = Deno.env.get("B2_KEY_ID");
  const b2AppKey = Deno.env.get("B2_APP_KEY");
  const b2Bucket = Deno.env.get("B2_BUCKET");
  const b2Endpoint = Deno.env.get("B2_ENDPOINT")?.replace(/^https?:\/\//, "").replace(/\/+$/, "");

  if (b2KeyId && b2AppKey && b2Bucket && b2Endpoint) {
    const parsedRegion = b2Endpoint.match(/^s3\.([^.]+)\.backblazeb2\.com$/i)?.[1];
    const region = Deno.env.get("B2_REGION") || parsedRegion || "us-east-005";
    return {
      provider: "b2",
      host: b2Endpoint,
      region,
      accessKeyId: b2KeyId,
      secretAccessKey: b2AppKey,
      bucket: b2Bucket,
    };
  }

  // Fallback to Cloudflare R2 secrets if configured
  const r2Account = Deno.env.get("R2_ACCOUNT_ID");
  const r2Key = Deno.env.get("R2_ACCESS_KEY_ID");
  const r2Secret = Deno.env.get("R2_SECRET_ACCESS_KEY");
  const r2Bucket = Deno.env.get("R2_BUCKET");
  if (r2Account && r2Key && r2Secret && r2Bucket) {
    return {
      provider: "r2",
      host: `${r2Account}.r2.cloudflarestorage.com`,
      region: "auto",
      accessKeyId: r2Key,
      secretAccessKey: r2Secret,
      bucket: r2Bucket,
    };
  }

  throw new Error(
    "Missing storage secrets: set B2_KEY_ID, B2_APP_KEY, B2_BUCKET, B2_ENDPOINT",
  );
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const cfg = getStorageConfig();
    const body = await req.json();
    const action = body.action;

    if (action === "sign-upload") {
      const clipDate = String(body.clip_date || new Date().toISOString().slice(0, 10)).replace(/[^0-9-]/g, "");
      const rawExt = String(body.ext || "mp4").toLowerCase().replace(/[^a-z0-9]/g, "");
      const ext = ["mp4", "webm", "mov", "m4v"].includes(rawExt) ? rawExt : "mp4";
      const storageKey = `${clipDate.slice(0, 4)}/${clipDate}/${crypto.randomUUID()}.${ext}`;
      const uploadUrl = await presignS3Url({
        method: "PUT",
        key: storageKey,
        expiresSec: 600,
        ...cfg,
      });
      return Response.json(
        { uploadUrl, storageKey, provider: cfg.provider },
        { headers: corsHeaders },
      );
    }

    if (action === "sign-read") {
      const keys: string[] = Array.isArray(body.keys) ? body.keys : [];
      const urls: Record<string, string> = {};
      await Promise.all(
        keys.map(async (key) => {
          urls[key] = await presignS3Url({
            method: "GET",
            key,
            expiresSec: 3600,
            ...cfg,
          });
        }),
      );
      return Response.json({ urls }, { headers: corsHeaders });
    }

    if (action === "delete") {
      const key = String(body.key || "");
      if (!key) throw new Error("key required");
      const deleteUrl = await presignS3Url({
        method: "DELETE",
        key,
        expiresSec: 120,
        ...cfg,
      });
      const res = await fetch(deleteUrl, { method: "DELETE" });
      if (!res.ok && res.status !== 404) {
        throw new Error(`Storage delete ${res.status}: ${await res.text()}`);
      }
      return Response.json({ ok: true }, { headers: corsHeaders });
    }

    throw new Error(`Unknown action: ${action}`);
  } catch (e) {
    console.error("reel-r2 failed:", e);
    const msg = e instanceof Error ? e.message : JSON.stringify(e);
    return Response.json({ error: msg }, { status: 500, headers: corsHeaders });
  }
});
