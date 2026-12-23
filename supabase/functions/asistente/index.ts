// Pasa a Claude las peticiones de la app (interpretar texto/foto, analizar patrones).
// La clave de Anthropic vive solo aquí, como secreto ANTHROPIC_API_KEY.
import { createClient } from "npm:@supabase/supabase-js@2";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const MODEL = Deno.env.get("CLAUDE_MODEL") ?? "claude-sonnet-5-5";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const u = createClient(URL_, ANON, { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } }, auth: { persistSession: false } });
  const { data: miembro } = await u.rpc("es_miembro");
  if (miembro !== true) return json({ error: "no autorizado" }, 401);
  if (!KEY) return json({ error: "Falta ANTHROPIC_API_KEY en los secretos de Supabase" }, 500);

  let body: { prompt?: string; imagen?: string; max?: number; esfuerzo?: string };
  try { body = await req.json(); } catch { return json({ error: "cuerpo no válido" }, 400); }
  const prompt = String(body.prompt ?? "").slice(0, 60000);
  if (!prompt) return json({ error: "sin texto" }, 400);

  const content: unknown[] = [];
  if (body.imagen) {
    const data = String(body.imagen).replace(/^data:image\/\w+;base64,/, "");
    if (data.length > 6_000_000) return json({ error: "imagen demasiado grande" }, 413);
    content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } });
  }
  content.push({ type: "text", text: prompt });

  // El modelo piensa antes de escribir y ese razonamiento también gasta max_tokens: con un tope bajo
  // se le acaba el espacio pensando y no llega texto. Por eso hay un mínimo, pida lo que pida la app.
  const max_tokens = Math.min(Math.max(Number(body.max) || 0, 8000), 16000);
  const esfuerzo = ["low", "medium", "high"].includes(body.esfuerzo ?? "") ? body.esfuerzo : undefined;

  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: MODEL, max_tokens, messages: [{ role: "user", content }],
      ...(esfuerzo ? { output_config: { effort: esfuerzo } } : {}),
    }),
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) return json({ error: out?.error?.message ?? `Claude respondió ${r.status}` }, 502);
  const text = (out.content ?? []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("");
  if (!text.trim()) {
    console.error("respuesta sin texto", out.stop_reason, out.usage?.output_tokens);
    return json({ error: out.stop_reason === "max_tokens" ? "el asistente se quedó sin espacio antes de escribir la respuesta" : `el asistente no devolvió texto (${out.stop_reason ?? "sin motivo"})` }, 502);
  }
  return json({ text, cortado: out.stop_reason === "max_tokens" });
});
