// Entrada por voz desde un Atajo de Siri.
// El atajo envía {clave, texto}; la función lo interpreta con Claude, lo guarda en eventos
// y devuelve una frase corta en texto plano para que Siri la lea en voz alta.
// Se despliega sin verificación de JWT: la autorización es la clave personal del atajo (tabla atajo_claves).
import { createClient } from "npm:@supabase/supabase-js@2";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const MODEL = Deno.env.get("CLAUDE_MODEL") ?? "claude-sonnet-5-5";
const TZ = "Europe/Madrid";

const admin = createClient(URL_, SERVICE, { auth: { persistSession: false } });
const texto = (s: string, status = 200) => new Response(s, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });

const TRN: Record<string, string> = { sube_rapido: "subiendo rápido", sube: "subiendo", estable: "estable", baja: "bajando", baja_rapido: "bajando rápido" };
const LTR: Record<number, string> = { 1: "baja_rapido", 2: "baja", 3: "estable", 4: "sube", 5: "sube_rapido" };
const FR = ["desayuno", "comida", "merienda", "cena"];
const HORAS: Record<string, string> = { desayuno: "06:00", comida: "12:30", merienda: "17:00", cena: "20:00" };

const num = (v: unknown): number | null => {
  if (v === "" || v == null) return null;
  const n = parseFloat(String(v).replace(",", "."));
  return isFinite(n) ? n : null;
};
const fmt = (n: number, d = 1) => (Math.round(n * 10 ** d) / 10 ** d).toLocaleString("es-ES");
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

async function sha256(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// Hora de Madrid
function madrid(ms: number) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, fecha: `${p.year}-${p.month}-${p.day}`, hhmm: `${p.hour}:${p.minute}` };
}
function madridAUtc(y: number, mo: number, d: number, h: number, mi: number) {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const m = madrid(guess);
  const off = Date.UTC(m.y, m.mo - 1, m.d, m.h, m.mi) - guess;
  return guess - off;
}

type Ev = { id: string; t: number; tipo: string; [k: string]: unknown };

function aEvento(e: Record<string, unknown>, ahora: number): Ev | null {
  const hoy = madrid(ahora);
  const m = /^(\d{1,2}):(\d{2})/.exec(String(e.hora ?? ""));
  let t = m ? madridAUtc(hoy.y, hoy.mo, hoy.d, +m[1], +m[2]) : ahora;
  if (e.ayer) t -= 864e5;
  if (!e.ayer && t > ahora + 5 * 60e3) t -= 864e5;
  const o: Ev = { id: uid(), t, tipo: String(e.tipo), origen: "siri" };
  switch (e.tipo) {
    case "glucosa": o.v = num(e.v); o.tr = TRN[String(e.tr)] ? e.tr : null; if (o.v == null) return null; break;
    case "rapida": case "basal": o.u = num(e.u); if (o.u == null) return null; break;
    case "comida": {
      const items = Array.isArray(e.items) ? e.items.map((i: Record<string, unknown>) => ({ n: String(i.n ?? ""), hc: num(i.hc) ?? 0 })) : [];
      o.desc = String(e.desc ?? ""); o.items = items;
      o.hc = num(e.hc) ?? items.reduce((s, i) => s + i.hc, 0);
      o.conf = String(e.conf ?? ""); o.sup = String(e.sup ?? "");
      break;
    }
    case "hipo": o.hc = num(e.hc) ?? 15; break;
    case "actividad": o.desc = String(e.desc ?? ""); o.min = num(e.min); o.int = e.int ? String(e.int) : null; break;
    case "nota": o.cat = String(e.cat ?? "otro"); o.texto = String(e.texto ?? ""); break;
    default: return null;
  }
  return o;
}

function franja(ahora: number, prof: Record<string, any>) {
  const { h, mi } = madrid(ahora); const mins = h * 60 + mi;
  let f = "cena", best = -1;
  for (const k of FR) {
    const m = /^(\d{1,2}):(\d{2})/.exec(prof.horas?.[k] || HORAS[k]); if (!m) continue;
    const v = +m[1] * 60 + +m[2]; if (v <= mins && v > best) { best = v; f = k; }
  }
  return f;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return texto("Usa POST", 405);
  let body: { clave?: string; texto?: string };
  try { body = await req.json(); } catch { return texto("No he recibido bien el mensaje. Revisa el atajo.", 400); }
  const clave = String(body.clave ?? "").trim();
  const msg = String(body.texto ?? "").trim().slice(0, 4000);
  if (!clave) return texto("Falta la clave del atajo.", 401);

  const { data: k } = await admin.from("atajo_claves").select("hash,usuario,email").eq("hash", await sha256(clave)).maybeSingle();
  if (!k) return texto("La clave del atajo no es válida. Crea una nueva en Perfil.", 401);
  const { data: inv } = await admin.from("invitados").select("email").eq("email", k.email).maybeSingle();
  if (!inv) return texto("Esta cuenta ya no tiene acceso a Glucosa D.", 401);
  if (!msg) return texto("No te he oído. Prueba otra vez.");
  if (!KEY) return texto("Falta la clave de Claude en Supabase.");
  await admin.from("atajo_claves").update({ ultimo_uso: new Date().toISOString() }).eq("hash", k.hash);

  const ahora = Date.now();
  const [{ data: pf }, { data: evs }, { data: lec }] = await Promise.all([
    admin.from("perfil").select("datos").eq("id", 1).maybeSingle(),
    admin.from("eventos").select("id,t,tipo,datos").gte("t", new Date(ahora - 864e5).toISOString()).order("t"),
    admin.from("lecturas").select("t,v,tr").gte("t", new Date(ahora - 20 * 60e3).toISOString()).order("t", { ascending: false }).limit(1),
  ]);
  const prof: Record<string, any> = { lo: 70, hi: 180, dia: 4, paso: 1, ...(pf?.datos ?? {}) };
  const previos: Ev[] = (evs ?? []).map((r) => ({ ...(r.datos ?? {}), id: r.id, t: new Date(r.t).getTime(), tipo: r.tipo }));
  const s = lec?.[0] ? { v: lec[0].v as number, tr: LTR[lec[0].tr as number] ?? null, t: new Date(lec[0].t).getTime() } : null;

  const now = madrid(ahora);
  const prompt = `Eres el asistente de registro de una mujer con diabetes tipo 1 en España. Convierte su mensaje (dictado por voz, puede tener errores de transcripción) en eventos para su diario.
Fecha y hora actual: ${now.fecha} ${now.hhmm} (hora de Madrid).
Perfil: rango ${prof.lo}-${prof.hi} mg/dL. Insulina rápida: NovoRapid. Basal: ${prof.basal || "no indicada"}.
Rutina habitual: ${prof.rutina || "no indicada"}
Comidas de siempre (usar estos valores si coinciden): ${prof.alim || "ninguna"}
${s ? `Glucosa actual del sensor: ${s.v} mg/dL${s.tr ? " (" + TRN[s.tr] + ")" : ""} a las ${madrid(s.t).hhmm}. No la registres como evento salvo que ella diga otro valor.` : ""}

Mensaje: """${msg}"""

Responde SOLO con JSON con esta forma:
{"eventos":[ ... ],"pregunta":string|null,"resumen":string}
Cada evento tiene "tipo" y "hora" ("HH:MM", 24 h; si dice "hace media hora" calcúlala; si no dice hora, usa la actual; si es de ayer añade "ayer":true). Tipos:
- {"tipo":"glucosa","v":mg/dL,"tr":"sube_rapido|sube|estable|baja|baja_rapido"|null}
- {"tipo":"rapida","u":unidades}  (NovoRapid o "rápida")
- {"tipo":"basal","u":unidades}
- {"tipo":"comida","desc":texto breve,"items":[{"n":alimento y ración estimada,"hc":gramos}],"hc":total gramos de carbohidratos,"conf":"alta|media|baja","sup":supuestos en una frase}
- {"tipo":"hipo","hc":gramos tomados para remontar}
- {"tipo":"actividad","desc":texto,"min":minutos|null,"int":"suave|moderada|intensa"|null}
- {"tipo":"nota","cat":"estrés|enfermedad|regla|sueño|alcohol|cambio de rutina|viaje|otro","texto":texto}
Para comidas estima carbohidratos con raciones españolas habituales. Si falta un dato clave, pon una sola pregunta corta en "pregunta" y registra igualmente tu mejor estimación. "resumen" es una frase muy corta en español, para leer en voz alta, de lo que has entendido (sin cifras de hidratos). No calcules dosis.`;

  let r: { eventos?: Record<string, unknown>[]; pregunta?: string | null; resumen?: string };
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL, max_tokens: 1500, messages: [{ role: "user", content: prompt }] }),
    });
    const out = await res.json();
    if (!res.ok) throw new Error(out?.error?.message ?? String(res.status));
    const t = (out.content ?? []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("");
    r = JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1));
  } catch (_e) {
    return texto("No he podido interpretarlo ahora. Prueba otra vez o apúntalo en la app.");
  }

  const nuevos = (r.eventos ?? []).map((e) => aEvento(e, ahora)).filter(Boolean) as Ev[];
  if (!nuevos.length) return texto(r.pregunta || "No he encontrado nada que apuntar. Prueba a decirlo de otra forma.");

  const { error } = await admin.from("eventos").insert(nuevos.map(({ id, t, tipo, ...datos }) => ({ id, t: new Date(t).toISOString(), tipo, datos, autor: k.usuario })));
  if (error) return texto("No he podido guardarlo. Prueba otra vez en un momento.");

  // Frase para Siri
  const partes: string[] = [`Apuntado: ${(r.resumen || "lo que me has contado").replace(/\.$/, "")}.`];
  const comidas = nuevos.filter((e) => e.tipo === "comida");
  const hc = comidas.reduce((a, e) => a + (num(e.hc) ?? 0), 0);
  if (comidas.length) partes.push(`Unos ${fmt(hc, 0)} gramos de hidratos.`);

  const gMsg = [...nuevos].reverse().find((e) => e.tipo === "glucosa");
  const g = gMsg ? { v: num(gMsg.v)!, tr: (gMsg.tr as string) ?? null } : s ? { v: s.v, tr: s.tr } : null;
  const lo = num(prof.lo) ?? 70;
  if (g) partes.push(`Estás en ${fmt(g.v, 0)}${g.tr ? ", " + TRN[g.tr] : ""}.`);

  const todos = [...previos, ...nuevos];
  const dia = (num(prof.dia) ?? 4) * 3600e3;
  const iob = todos.filter((e) => e.tipo === "rapida" && e.t <= ahora && e.t > ahora - dia)
    .reduce((a, e) => a + (num(e.u) ?? 0) * Math.max(0, 1 - (ahora - e.t) / dia), 0);
  const dosisDicha = nuevos.find((e) => e.tipo === "rapida");

  if (g && g.v < lo) {
    partes.push(`Estás por debajo de ${lo}: primero remonta. No calculo dosis.`);
  } else if (comidas.length && !dosisDicha) {
    const fr = franja(ahora, prof);
    const ratio = num(prof.ratios?.[fr]), isf = num(prof.isf), obj = num(prof.obj), paso = num(prof.paso) ?? 1;
    if (!ratio || !isf || !obj) {
      partes.push("Para decirte la dosis, rellena tus ratios en Perfil.");
    } else {
      const comida = hc / ratio;
      let corr = 0;
      if (g) {
        const ta = g.tr ? num(prof.trend?.[g.tr]) : null;
        corr = ((g.v + (ta ?? 0)) - obj) / isf;
        if (corr > 0 && iob > 0) corr = Math.max(0, corr - iob);
      }
      const total = Math.round(Math.max(0, comida + corr) / paso) * paso;
      partes.push(`Con tu ratio de ${fr} salen ${fmt(total)} unidades${iob > 0.05 ? `, ya descontando ${fmt(iob)} de insulina activa` : ""}${g ? "" : ", sin contar corrección porque no tengo tu glucosa"}.`);
      if (g && g.v < 100 && (g.tr === "baja" || g.tr === "baja_rapido")) partes.push("Vas bajando: quizá mejor comer primero.");
    }
  } else if (dosisDicha) {
    partes.push(`Dosis de ${fmt(num(dosisDicha.u) ?? 0)} unidades apuntada.`);
  }

  const ultima = previos.filter((e) => e.tipo === "rapida" && ahora - e.t < 2 * 36e5).pop();
  if (ultima && !dosisDicha && comidas.length) partes.push(`Ojo: te pusiste ${fmt(num(ultima.u) ?? 0)} unidades a las ${madrid(ultima.t).hhmm}.`);
  if (g && g.v >= 250) partes.push("Con 250 o más, buen momento para mirar cetonas.");
  if (r.pregunta) partes.push(`Una duda: ${r.pregunta} Si hace falta, corrígelo en la app.`);

  return texto(partes.join(" "));
});
