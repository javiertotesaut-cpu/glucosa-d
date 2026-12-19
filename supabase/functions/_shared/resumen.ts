// Resumen de la semana: el domingo por la tarde (hora de Madrid) mira los últimos 7 días, los compara con los 7 anteriores,
// busca lo que se repite y lo manda como aviso. Se guarda en public.resumenes para leerlo entero en Historial.
// No propone dosis ni ratios nuevos: solo cuenta lo que ha pasado.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { enviarPush } from "./avisos.ts";
import { patronesActivos } from "./patrones_bd.ts";
import { fmt, madrid, num, rowAEv, TZ, type Ev, type Perfil } from "./comun.ts";

const KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const MODEL = Deno.env.get("CLAUDE_MODEL") ?? "claude-sonnet-5-5";
const DIA = 864e5;
const FRANJAS: [string, number, number][] = [["madrugada", 0, 6], ["mañana", 6, 12], ["tarde", 12, 18], ["noche", 18, 24]];

const diaSemana = (ms: number) => new Intl.DateTimeFormat("es-ES", { timeZone: TZ, weekday: "long" }).format(new Date(ms));
const esDomingo = (ms: number) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "short" }).format(new Date(ms)) === "Sun";

type L = { t: number; v: number };

function estadisticas(lec: L[], ev: Ev[], ini: number, fin: number, lo: number, hi: number) {
  const S = lec.filter((p) => p.t >= ini && p.t < fin), V = S.map((p) => p.v), n = V.length;
  const media = n ? V.reduce((a, b) => a + b, 0) / n : null;
  const sd = n > 1 && media != null ? Math.sqrt(V.reduce((a, b) => a + (b - media) ** 2, 0) / (n - 1)) : null;
  const bajadas: { t: number; min: number }[] = [];
  let fin_ = 0;
  for (const p of S) {
    if (p.v >= lo) continue;
    const ult = bajadas[bajadas.length - 1];
    if (ult && p.t - fin_ <= 15 * 60e3) { ult.min = Math.min(ult.min, p.v); } else bajadas.push({ t: p.t, min: p.v });
    fin_ = p.t;
  }
  const E = ev.filter((e) => e.t >= ini && e.t < fin);
  const dias = new Set(E.filter((e) => e.tipo === "comida" || e.tipo === "rapida").map((e) => madrid(e.t).fecha)).size || 1;
  return {
    lecturas: n, media, cv: sd && media ? sd / media * 100 : null,
    enRango: n ? V.filter((v) => v >= lo && v <= hi).length / n * 100 : null,
    bajo: n ? V.filter((v) => v < lo).length / n * 100 : null,
    alto: n ? V.filter((v) => v > hi).length / n * 100 : null,
    bajadas, S, E,
    hcDia: E.filter((e) => e.tipo === "comida").reduce((s, e) => s + (num(e.hc) ?? 0), 0) / dias,
    rapDia: E.filter((e) => e.tipo === "rapida").reduce((s, e) => s + (num(e.u) ?? 0), 0) / dias,
  };
}

/** Detalle compacto para que Claude encuentre lo que se repite */
function detalle(st: ReturnType<typeof estadisticas>, lo: number, hi: number) {
  const porDia = new Map<string, L[]>();
  for (const p of st.S) { const k = madrid(p.t).fecha; if (!porDia.has(k)) porDia.set(k, []); porDia.get(k)!.push(p); }
  const dias = [...porDia.entries()].map(([k, a]) => {
    const fr = FRANJAS.map(([n, h0, h1]) => {
      const v = a.filter((p) => { const h = madrid(p.t).h; return h >= h0 && h < h1; }).map((p) => p.v);
      return v.length ? `${n} media ${Math.round(v.reduce((x, y) => x + y, 0) / v.length)} (mín ${Math.min(...v)}, máx ${Math.max(...v)})` : null;
    }).filter(Boolean).join("; ");
    const inr = Math.round(a.filter((p) => p.v >= lo && p.v <= hi).length / a.length * 100);
    return `${diaSemana(a[0].t)} ${k}: ${inr} % en rango. ${fr}`;
  });
  const cerca = (t: number) => { let b: L | null = null; for (const p of st.S) if (Math.abs(p.t - t) <= 20 * 60e3 && (!b || Math.abs(p.t - t) < Math.abs(b.t - t))) b = p; return b?.v ?? "?"; };
  const pico = (t: number) => { const v = st.S.filter((p) => p.t > t && p.t <= t + 3 * 3600e3).map((p) => p.v); return v.length ? Math.max(...v) : "?"; };
  const evs = st.E.filter((e) => ["comida", "rapida", "hipo", "actividad", "nota"].includes(e.tipo)).map((e) => {
    const m = madrid(e.t), q = `${diaSemana(e.t).slice(0, 3)} ${m.hhmm}`;
    if (e.tipo === "comida") return `${q} comida ${Math.round(num(e.hc) ?? 0)} g HC (${String(e.desc ?? "").slice(0, 60)}): antes ${cerca(e.t)}, pico en 3 h ${pico(e.t)}`;
    if (e.tipo === "rapida") return `${q} NovoRapid ${fmt(num(e.u) ?? 0)} u`;
    if (e.tipo === "hipo") return `${q} hipo tratada con ${fmt(num(e.hc) ?? 15, 0)} g`;
    if (e.tipo === "actividad") return `${q} ${e.prevista ? "actividad prevista" : "actividad"}: ${String(e.desc ?? "")} ${e.min ? e.min + " min" : ""}`;
    return `${q} nota (${e.cat}): ${String(e.texto ?? "").slice(0, 80)}`;
  });
  const baj = st.bajadas.map((b) => `${diaSemana(b.t)} ${madrid(b.t).hhmm} mínimo ${b.min}`);
  return `Por día:\n${dias.join("\n")}\n\nBajadas:\n${baj.join("\n") || "ninguna"}\n\nRegistros:\n${evs.join("\n") || "sin registros"}`;
}

const r0 = (x: number | null) => (x == null ? "--" : String(Math.round(x)));

export async function resumenSemanal(admin: SupabaseClient, opc: { forzar?: boolean } = {}) {
  const ahora = Date.now();
  if (!opc.forzar && (!esDomingo(ahora) || madrid(ahora).h < 20)) return { hecho: false };
  const { data: pf } = await admin.from("perfil").select("datos").eq("id", 1).maybeSingle();
  const prof: Perfil = { lo: 70, hi: 180, ...(pf?.datos ?? {}) };
  if (!opc.forzar && prof.avisos?.resumen === false) return { hecho: false };
  const semana = madrid(ahora).fecha;
  if (!opc.forzar) {
    // Reserva la semana; si ya existe, ya se hizo (o se está haciendo)
    const { error } = await admin.from("resumenes").insert({ semana });
    if (error) {
      // Ya existe: solo se rehace si lo pidió ella a mano desde la app (ese no manda aviso)
      const { data: ya } = await admin.from("resumenes").select("datos").eq("semana", semana).maybeSingle();
      if (!ya?.datos?.manual) return { hecho: false, motivo: "ya hecho" };
      const { data: mio } = await admin.from("resumenes").update({ datos: { reservado: true } }).eq("semana", semana).eq("datos->>manual", "true").select("semana");
      if (!mio?.length) return { hecho: false, motivo: "ya hecho" };
    }
  }

  // Si ella lo pide a mano el día que ya llegó el aviso, no se vuelve a avisar
  let manual = false;
  if (opc.forzar) { const { data: ya } = await admin.from("resumenes").select("datos").eq("semana", semana).maybeSingle(); manual = !ya || !!ya.datos?.manual; }
  const lo = num(prof.lo) ?? 70, hi = num(prof.hi) ?? 180;
  const desde = new Date(ahora - 14 * DIA).toISOString();
  const lec: L[] = [];
  for (let p = 0; p < 10; p++) {
    const { data } = await admin.from("lecturas").select("t,v").gte("t", desde).order("t").range(p * 1000, p * 1000 + 999);
    lec.push(...(data ?? []).map((r) => ({ t: new Date(r.t).getTime(), v: r.v as number })));
    if (!data || data.length < 1000) break;
  }
  const { data: evs } = await admin.from("eventos").select("id,t,tipo,datos").gte("t", desde).order("t").limit(3000);
  const ev = (evs ?? []).map(rowAEv);
  const esta = estadisticas(lec, ev, ahora - 7 * DIA, ahora + 1, lo, hi);
  const ant = estadisticas(lec, ev, ahora - 14 * DIA, ahora - 7 * DIA, lo, hi);
  // Patrones que ha encontrado la app (sección Patrones): entran en "Lo que se repite"
  const pats = await patronesActivos(admin).catch(() => []);
  const nuevosSemana = pats.filter((p) => new Date(p.primera).getTime() >= ahora - 7 * DIA);
  const patsTxt = pats.map((p) => `- ${p.titulo}${new Date(p.primera).getTime() >= ahora - 7 * DIA ? " (nuevo esta semana)" : ""}: ${p.texto}`).join("\n");
  const datos = {
    enRango: esta.enRango, bajo: esta.bajo, alto: esta.alto, media: esta.media, cv: esta.cv, bajadas: esta.bajadas.length,
    antes: { enRango: ant.enRango, media: ant.media, bajadas: ant.bajadas.length }, lecturas: esta.lecturas,
    patrones: pats.map((p) => p.clave), patronesNuevos: nuevosSemana.map((p) => p.clave),
  };

  const cifras = esta.lecturas
    ? `${r0(esta.enRango)} % en rango${ant.enRango != null ? ` (la anterior ${r0(ant.enRango)} %)` : ""}, media ${r0(esta.media)}, ${esta.bajadas.length} ${esta.bajadas.length === 1 ? "bajada" : "bajadas"}.`
    : "Esta semana no han llegado lecturas del sensor.";
  let titulo = "Tu semana: " + (esta.lecturas ? `${r0(esta.enRango)} % en rango` : "sin datos del sensor");
  let aviso = cifras, texto = cifras + (pats.length ? `\n\nLo que se repite:\n${pats.map((p) => `${p.titulo}. ${p.texto}`).join("\n")}` : "");

  if (KEY && (esta.lecturas > 50 || esta.E.length >= 5)) {
    const prompt = `Eres el asistente de la app Sintonía. Escribe el resumen semanal para una mujer con diabetes tipo 1 (NovoRapid + basal) que conoce muy bien su tratamiento${prof.nombre ? `; se llama ${prof.nombre}` : ""}. Háblale de tú, en español de España, cercano y concreto, sin dramatizar.
Reglas: no recomiendes consultar al médico; no propongas dosis, unidades ni ratios nuevos ni ningún número de tratamiento; describe lo que ha pasado y lo que se repite. Un patrón solo cuenta si se repite al menos 2 días (di cuáles). Si hay pocos datos, dilo.

Su rango: ${lo}-${hi} mg/dL.
Esta semana (7 días hasta hoy ${semana}): ${r0(esta.enRango)} % en rango, ${r0(esta.bajo)} % bajo, ${r0(esta.alto)} % alto, media ${r0(esta.media)} mg/dL, variabilidad ${r0(esta.cv)} %, ${esta.bajadas.length} bajadas, ${r0(esta.hcDia)} g de HC al día, ${fmt(esta.rapDia)} u de NovoRapid al día.
Semana anterior: ${ant.lecturas ? `${r0(ant.enRango)} % en rango, media ${r0(ant.media)}, ${ant.bajadas.length} bajadas` : "sin datos"}.

${detalle(esta, lo, hi)}

Patrones que ha detectado la app contando las últimas semanas (cuéntalos en "Lo que se repite", empezando por los nuevos, con sus días; no los repitas literalmente):
${patsTxt || "ninguno"}

Responde SOLO con JSON: {"titulo": máximo 45 caracteres para la notificación, "aviso": máximo 150 caracteres con lo más importante, "texto": texto plano sin Markdown con 4 apartados separados por una línea en blanco, cada uno empezando por su nombre y dos puntos: "Cómo ha ido", "Lo que se repite", "Lo que ha ido bien", "Para fijarte esta semana". Frases cortas, 2-4 por apartado.}`;
    try {
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: MODEL, max_tokens: 1500, messages: [{ role: "user", content: prompt }] }),
      });
      const out = await r.json();
      const t = (out.content ?? []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("");
      const j = JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1));
      if (j.texto) { texto = String(j.texto); titulo = String(j.titulo || titulo).slice(0, 60); aviso = String(j.aviso || cifras).slice(0, 180); }
    } catch (err) { console.error("resumen claude", err); }
  }

  await admin.from("resumenes").upsert({ semana, titulo, texto, datos: { ...datos, aviso, ...(manual ? { manual: true } : {}) } });
  const enviados = opc.forzar ? 0 : await enviarPush(admin, { titulo, texto: aviso, tag: "resumen", url: "./#historial" });
  return { hecho: true, semana, titulo, enviados };
}
