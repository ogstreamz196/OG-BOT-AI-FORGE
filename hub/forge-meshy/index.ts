// forge-meshy: OFFLINE FORGE's Print 3D backup engine (the owner, 2026-12-22). Runs on the OGSTREAMZ hub, where the
// MESHY_API_KEY secret lives; the key never leaves this function. Source of truth: OG-BOT-AI-FORGE/hub/forge-meshy.
//
// The Forge's browser calls it with its own sign-in. The token is checked with the Forge's sign-in service and only the
// two D.EV accounts get through, so nobody else can spend credits. The shared ogstreamz-meshy helper is untouched.
//
//   POST { action: "balance" }                    -> { balance }
//   POST { action: "start", images: [1-4] }       -> { task_id }   (20 credits; the studio asks first)
//   POST { action: "status", task_id }            -> { status, progress, glb?, error? }
const MESHY = "https://api.meshy.ai/openapi/v2";
const FORGE = "https://hukxeaewihywbkstkgyf.supabase.co";
const FORGE_KEY = "sb_publishable_bODYUbyzyXONVaERogULBw_-_6nfdrq"; // public by design
const DEV = ["ogstreamz196@gmail.com", "ogbot196@gmail.com"];
const ORIGINS = /^(https:\/\/(offline\.ogbot\.co\.uk|ogcloud\.lovable\.app)|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/;
const IMAGE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_IMAGE = 6_000_000;

Deno.serve(async (req) => {
  const origin = req.headers.get("origin") ?? "";
  const headers: Record<string, string> = { "content-type": "application/json", vary: "Origin" };
  if (ORIGINS.test(origin)) {
    headers["access-control-allow-origin"] = origin;
    headers["access-control-allow-headers"] = "authorization, content-type";
    headers["access-control-allow-methods"] = "POST, OPTIONS";
  }
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim() ?? "";
  if (!token) return json({ error: "Sign in with a D.EV account" }, 401);
  try {
    const r = await fetch(`${FORGE}/auth/v1/user`, {
      headers: { apikey: FORGE_KEY, authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    });
    const u = r.ok ? await r.json() : null;
    if (!u?.email_confirmed_at || !DEV.includes(String(u.email ?? "").toLowerCase()))
      return json({ error: "Sign in with a D.EV account" }, 401);
  } catch {
    return json({ error: "Couldn't check your sign-in. Try again." }, 502);
  }

  const key = Deno.env.get("MESHY_API_KEY");
  if (!key) return json({ error: "Meshy isn't set up on the hub" }, 503);
  let b: Record<string, unknown>;
  try {
    b = await req.json();
  } catch {
    return json({ error: "Send JSON" }, 400);
  }
  const meshy = async (url: string, body?: unknown) => {
    const r = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(60_000),
    });
    return { ok: r.ok, status: r.status, d: await r.json().catch(() => ({})) };
  };
  try {
    if (b.action === "balance") {
      const r = await meshy("https://api.meshy.ai/openapi/v1/balance");
      return r.ok ? json({ balance: r.d.balance }) : json({ error: "Meshy didn't give a balance" }, 502);
    }
    if (b.action === "start") {
      const images = Array.isArray(b.images) ? b.images : [];
      if (images.length < 1 || images.length > 4 || !images.every((i) => typeof i === "string" && i.length < MAX_IMAGE && IMAGE.test(i)))
        return json({ error: "Send 1 to 4 PNG, JPG or WebP pictures" }, 400);
      // image_enhancement OFF is what keeps the shape true: with it on, a solid test shape came back as a hollow
      // vase 9% too wide (70 mm instead of 64 mm); off, it was within 0.5 mm on average at 100 mm tall.
      const common = { ai_model: "latest", should_texture: false, image_enhancement: false, target_formats: ["glb"] };
      const r = images.length === 1
        ? await meshy(`${MESHY}/image-to-3d`, { image_url: images[0], ...common })
        : await meshy(`${MESHY}/multi-image-to-3d`, { image_urls: images, ...common });
      console.log("[forge-meshy] start", images.length, r.status);
      if (!r.ok) return json({ error: r.status === 402 ? "Not enough Meshy credits" : String(r.d.message ?? "Meshy refused the pictures").slice(0, 200) }, 502);
      return json({ task_id: r.d.id });
    }
    if (b.action === "status") {
      const id = String(b.task_id ?? "");
      if (!/^[0-9a-f-]{36}$/.test(id)) return json({ error: "task_id needed" }, 400);
      const r = await meshy(`${MESHY}/tasks/${id}`);
      if (!r.ok) return json({ error: "Meshy doesn't know that model" }, 502);
      return json({
        status: r.d.status, progress: r.d.progress ?? 0,
        ...(r.d.output?.model_urls?.glb ? { glb: r.d.output.model_urls.glb } : {}),
        ...(r.d.task_error?.message ? { error: String(r.d.task_error.message).slice(0, 200) } : {}),
      });
    }
    return json({ error: "Unknown action" }, 400);
  } catch {
    return json({ error: "Meshy didn't answer. Try again." }, 502);
  }
});
