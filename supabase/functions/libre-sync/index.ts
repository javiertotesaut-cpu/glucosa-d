// Lee la glucosa de LibreLinkUp (cuenta de seguidor) y la guarda en public.lecturas.
// La llama pg_cron cada 5 minutos con la cabecera x-cron-secret (guardada en public.cron_secreto), o un miembro desde la app.
// API no oficial de LibreLinkUp (la misma que usa nightscout-librelink-up).
import { createClient } from "npm:@supabase/supabase-js@2";
import { comprobarAvisos } from "../_shared/avisos.ts";
import { resumenSemanal } from "../_shared/resumen.ts";
import { revisarPatrones } from "../_shared/patrones_bd.ts";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const EMAIL = Deno.env.get("LIBRE_EMAIL") ?? "";
const PASSWORD = Deno.env.get("LIBRE_PASSWORD") ?? "";
const VERSION = Deno.env.get("LIBRE_VERSION") ?? "4.16.0";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...cors, "Content-Type": "application/json" } });

const admin = createClient(URL_, SERVICE, { auth: { persistSession: false } });

function baseHeaders(): Record<string, string> {
  return {
    "User-Agent": "Mozilla/5.0 (iPhone; CPU OS 17_4_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4.1 Mobile/15E148 Safari/604.1",
    "Content-Type": "application/json;charset=UTF-8",
    "Accept": "application/json",
    "product": "llu.ios",
    "version": VERSION,
  };
}

async function sha256(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// "12/18/2026 9:34:11 PM" (UTC) -> Date
function parseFactory(ts: string): Date | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2}):(\d{2}) ?(AM|PM)?$/i.exec(ts?.trim() ?? "");
  if (!m) return null;
  let h = +m[4];
  if (m[7]) { const pm = m[7].toUpperCase() === "PM"; if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
  return new Date(Date.UTC(+m[3], +m[1] - 1, +m[2], h, +m[5], +m[6]));
}

type Estado = { host?: string; token?: string; expira?: string; cuenta_hash?: string; paciente?: string; fallos?: number; ultimo_intento?: string };

async function login(host = "api-eu.libreview.io"): Promise<Estado> {
  for (let i = 0; i < 3; i++) {
    const r = await fetch(`https://${host}/llu/auth/login`, {
      method: "POST", headers: baseHeaders(), body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`login HTTP ${r.status}`);
    const d = body?.data;
    if (d?.redirect && d?.region) { host = `api-${String(d.region).toLowerCase()}.libreview.io`; continue; }
    if (body?.status !== 0 || !d?.authTicket?.token) {
      const paso = d?.step?.type ? ` (pendiente: ${d.step.type}; abre LibreLinkUp en el móvil y acepta)` : "";
      throw new Error(`login rechazado, status ${body?.status}${paso}`);
    }
    return {
      host, token: d.authTicket.token,
      expira: new Date((d.authTicket.expires ?? 0) * 1000).toISOString(),
      cuenta_hash: await sha256(d.user.id),
    };
  }
  throw new Error("demasiadas redirecciones de región");
}

async function llu(e: Estado, path: string) {
  const r = await fetch(`https://${e.host}${path}`, {
    headers: { ...baseHeaders(), Authorization: `Bearer ${e.token}`, "account-id": e.cuenta_hash! },
  });
  if (r.status === 401) throw Object.assign(new Error("token caducado"), { auth: true });
  if (!r.ok) throw new Error(`${path} HTTP ${r.status}`);
  const b = await r.json();
  if (b?.status !== 0 && b?.status !== undefined) throw Object.assign(new Error(`${path} status ${b.status}`), { auth: true });
  return b.data;
}

// Tras 3 fallos seguidos de inicio de sesión, el cron espera 1 hora entre intentos para no bloquear la cuenta.
// Un "Actualizar" manual desde la app sí lo intenta siempre.
async function loginConFreno(e: Estado, manual: boolean): Promise<Estado> {
  const fallos = e.fallos ?? 0;
  const ult = e.ultimo_intento ? new Date(e.ultimo_intento).getTime() : 0;
  if (!manual && fallos >= 3 && Date.now() - ult < 3600e3) {
    throw new Error(`Libre en pausa tras ${fallos} fallos de inicio de sesión. Revisa el email y la contraseña de LibreLinkUp; se reintenta cada hora.`);
  }
  try {
    const n = await login(e.host ?? undefined);
    await admin.from("libre_estado").upsert({ id: 1, fallos: 0, ultimo_intento: new Date().toISOString() });
    return { ...n, fallos: 0 };
  } catch (err) {
    await admin.from("libre_estado").upsert({ id: 1, fallos: fallos + 1, ultimo_intento: new Date().toISOString() });
    throw err;
  }
}

async function sync(manual: boolean) {
  if (!EMAIL || !PASSWORD) throw new Error("Faltan LIBRE_EMAIL y LIBRE_PASSWORD en los secretos de la función");
  const { data: row } = await admin.from("libre_estado").select("*").eq("id", 1).maybeSingle();
  let e: Estado = row ?? {};
  const valid = e.token && e.expira && new Date(e.expira).getTime() > Date.now() + 3600e3;
  if (!valid) e = { ...(await loginConFreno(e, manual)), paciente: e.paciente };

  let graph;
  for (let intento = 0; intento < 2; intento++) {
    try {
      if (!e.paciente) {
        const conns = await llu(e, "/llu/connections");
        if (!conns?.length) throw new Error("La cuenta de LibreLinkUp no sigue a nadie todavía");
        e.paciente = conns[0].patientId;
      }
      graph = await llu(e, `/llu/connections/${e.paciente}/graph`);
      break;
    } catch (err) {
      if ((err as { auth?: boolean }).auth && intento === 0) { e = { ...(await loginConFreno(e, manual)), paciente: undefined }; continue; }
      throw err;
    }
  }

  const filas = new Map<string, { t: string; v: number; tr: number | null }>();
  for (const g of graph?.graphData ?? []) {
    const d = parseFactory(g.FactoryTimestamp); if (d && g.ValueInMgPerDl) filas.set(d.toISOString(), { t: d.toISOString(), v: Math.round(g.ValueInMgPerDl), tr: null });
  }
  const cur = graph?.connection?.glucoseMeasurement;
  if (cur) {
    const d = parseFactory(cur.FactoryTimestamp);
    if (d && cur.ValueInMgPerDl) filas.set(d.toISOString(), { t: d.toISOString(), v: Math.round(cur.ValueInMgPerDl), tr: cur.TrendArrow ?? null });
  }
  const lista = [...filas.values()];
  // Las del gráfico no traen flecha: no pisar la flecha de una lectura ya guardada
  const conFlecha = lista.filter((f) => f.tr != null), sinFlecha = lista.filter((f) => f.tr == null);
  if (sinFlecha.length) { const { error } = await admin.from("lecturas").upsert(sinFlecha.map(({ t, v }) => ({ t, v })), { onConflict: "t", ignoreDuplicates: true }); if (error) throw error; }
  if (conFlecha.length) { const { error } = await admin.from("lecturas").upsert(conFlecha, { onConflict: "t" }); if (error) throw error; }

  const { fallos: _f, ultimo_intento: _u, ...guardar } = e;
  await admin.from("libre_estado").upsert({ id: 1, ...guardar, ultimo_ok: new Date().toISOString(), ultimo_error: null, actualizado: new Date().toISOString() });
  return { lecturas: lista.length, ultima: cur ? { v: cur.ValueInMgPerDl, tr: cur.TrendArrow } : null };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  // Autorización: cron con secreto, o miembro de la app con su sesión
  const enviado = req.headers.get("x-cron-secret");
  let okCron = false;
  if (enviado) { const { data } = await admin.from("cron_secreto").select("valor").eq("id", 1).maybeSingle(); okCron = !!data?.valor && data.valor === enviado; }
  if (!okCron) {
    const auth = req.headers.get("Authorization") ?? "";
    const u = createClient(URL_, ANON, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
    const { data } = await u.rpc("es_miembro");
    if (data !== true) return json({ error: "no autorizado" }, 401);
  }
  // Desde la app se puede pedir el resumen de la semana en el momento (sin aviso)
  const cuerpo = await req.json().catch(() => ({}));
  if (!okCron && cuerpo?.resumen === true) {
    try { return json(await resumenSemanal(admin, { forzar: true })); } catch (err) { return json({ error: String((err as Error)?.message ?? err) }, 500); }
  }
  // Y buscar patrones en el momento (sin aviso: ella ya los está mirando)
  if (!okCron && cuerpo?.patrones === true) {
    try { return json(await revisarPatrones(admin, { forzar: true })); } catch (err) { return json({ error: String((err as Error)?.message ?? err) }, 500); }
  }
  let res: Response;
  try {
    res = json(await sync(!okCron));
  } catch (err) {
    const msg = String((err as Error)?.message ?? err).slice(0, 300);
    await admin.from("libre_estado").upsert({ id: 1, ultimo_error: msg, actualizado: new Date().toISOString() });
    res = json({ error: msg }, 502);
  }
  // Avisos: se comprueban siempre (también si el Libre falla, para avisar de "sin datos del sensor")
  if (okCron) { try { await comprobarAvisos(admin); } catch (err) { console.error("avisos", err); } }
  // Domingo por la tarde: resumen de la semana (solo una vez por semana)
  // (en segundo plano: pedir el texto a Claude tarda más que la espera del cron)
  if (okCron) {
    // Patrones cada 3 horas (y el aviso si hay uno nuevo), antes del resumen para que el domingo salgan al día
    const tarea = revisarPatrones(admin).catch((err) => console.error("patrones", err))
      .then(() => resumenSemanal(admin)).catch((err) => console.error("resumen", err));
    // deno-lint-ignore no-explicit-any
    const rt = (globalThis as any).EdgeRuntime;
    if (rt?.waitUntil) rt.waitUntil(tarea); else await tarea;
  }
  return res;
});
