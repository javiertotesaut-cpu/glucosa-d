// Entrada desde Atajos de Apple (Siri, Apple Watch y automatizaciones).
// Formas de llamarla (POST, JSON), siempre con la clave personal que se crea en Perfil:
//   {clave, texto}                                   -> lo dictado; Claude lo interpreta, se guarda y se responde una frase para Siri
//   {clave, entreno: {tipo, min, km, kcal, fc}}      -> automatización "Al terminar un entreno del Apple Watch"
//   {clave, salud: {km, pasos, fecha?}}              -> resumen diario de Salud (atajo programado por la noche)
// Responde en texto plano. Se despliega sin verificación de JWT: la autoriza la clave (tabla atajo_claves).
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  actividadCerca, correccion, evAFila, fmt, franja, iob, LTR, madrid, madridAUtc, num, rowAEv, sha256, TRN, uid,
  type Ev, type Perfil,
} from "../_shared/comun.ts";
import { correccionPrevista, prever, r5 } from "../_shared/prevision.ts";
import { alimentosPrompt, COMIDA_FMT, COMIDA_REGLAS, resolverItem } from "../_shared/comida.ts";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const KEY = Deno.env.get("ANTHROPIC_API_KEY") ?? "";
const MODEL = Deno.env.get("CLAUDE_MODEL") ?? "claude-sonnet-5-5";

const admin = createClient(URL_, SERVICE, { auth: { persistSession: false } });
const texto = (s: string, status = 200) => new Response(s, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });

function aEvento(e: Record<string, unknown>, ahora: number, prof: Perfil): Ev | null {
  const hoy = madrid(ahora);
  const m = /^(\d{1,2}):(\d{2})/.exec(String(e.hora ?? ""));
  let t = m ? madridAUtc(hoy.y, hoy.mo, hoy.d, +m[1], +m[2]) : ahora;
  if (e.ayer) t -= 864e5;
  const prevista = e.tipo === "actividad" && e.prevista === true;
  if (!e.ayer && !prevista && t > ahora + 5 * 60e3) t -= 864e5;
  if (prevista && t < ahora - 60 * 60e3) t += 864e5; // "a las 7" dicho por la noche = mañana
  const o: Ev = { id: uid(), t, tipo: String(e.tipo), origen: "siri" };
  switch (e.tipo) {
    case "glucosa": o.v = num(e.v); o.tr = TRN[String(e.tr)] ? e.tr : null; if (o.v == null) return null; break;
    case "rapida": case "basal": o.u = num(e.u); if (o.u == null) return null; break;
    case "comida": {
      const items = Array.isArray(e.items) ? e.items.map((i: Record<string, unknown>) => resolverItem(i, prof)) : [];
      o.desc = String(e.desc ?? ""); o.items = items;
      o.hc = items.length ? items.reduce((s, i) => s + (i.hc as number), 0) : num(e.hc) ?? 0;
      o.conf = String(e.conf ?? ""); o.sup = String(e.sup ?? "");
      break;
    }
    case "hipo": o.hc = num(e.hc) ?? 15; break;
    case "actividad": o.desc = String(e.desc ?? ""); o.min = num(e.min); o.km = num(e.km); o.int = e.int ? String(e.int) : null; if (prevista) o.prevista = true; break;
    case "nota": o.cat = String(e.cat ?? "otro"); o.texto = String(e.texto ?? ""); break;
    default: return null;
  }
  return o;
}

async function guardar(evs: Ev[], autor: string) {
  const { error } = await admin.from("eventos").insert(evs.map((e) => evAFila(e, autor)));
  return !error;
}

// Intensidad aproximada de un entreno del reloj
function intensidad(min: number | null, km: number | null, kcal: number | null, fc: number | null, tipo: string) {
  if (fc != null) return fc >= 150 ? "intensa" : fc >= 115 ? "moderada" : "suave";
  if (/carrera|correr|running|run/i.test(tipo) && km && min) return km / (min / 60) >= 9 ? "intensa" : "moderada";
  if (kcal != null && min) return kcal / min >= 10 ? "intensa" : kcal / min >= 5 ? "moderada" : "suave";
  return null;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return texto("Usa POST", 405);
  // deno-lint-ignore no-explicit-any
  let body: any;
  try { body = await req.json(); } catch { return texto("No he recibido bien el mensaje. Revisa el atajo.", 400); }
  const clave = String(body?.clave ?? "").trim();
  if (!clave) return texto("Falta la clave del atajo.", 401);

  const { data: k } = await admin.from("atajo_claves").select("hash,usuario,email").eq("hash", await sha256(clave)).maybeSingle();
  if (!k) return texto("La clave del atajo no es válida. Crea una nueva en Perfil.", 401);
  const { data: inv } = await admin.from("invitados").select("email").eq("email", k.email).maybeSingle();
  if (!inv) return texto("Esta cuenta ya no tiene acceso a Sintonía.", 401);
  await admin.from("atajo_claves").update({ ultimo_uso: new Date().toISOString() }).eq("hash", k.hash);
  const ahora = Date.now();

  // ---- Entreno del Apple Watch (automatización) ----
  if (body.entreno) {
    const w = body.entreno;
    const min = num(w.min), km = num(w.km), kcal = num(w.kcal), fc = num(w.fc);
    const tipo = String(w.tipo ?? "Entreno").slice(0, 60);
    const fin = w.fin ? new Date(w.fin).getTime() : ahora;
    const ev: Ev = {
      id: uid(), t: (isFinite(fin) ? fin : ahora) - (min ?? 0) * 60e3, tipo: "actividad", origen: "reloj",
      desc: tipo + (km ? ` ${fmt(km)} km` : ""), min, km, kcal, fc, int: intensidad(min, km, kcal, fc, tipo),
    };
    // Evita duplicados si la automatización se dispara dos veces
    const { data: dup } = await admin.from("eventos").select("id").eq("tipo", "actividad")
      .gte("t", new Date(ev.t - 10 * 60e3).toISOString()).lte("t", new Date(ev.t + 10 * 60e3).toISOString()).limit(1);
    if (dup?.length) return texto("Ese entreno ya estaba apuntado.");
    return texto(await guardar([ev], k.usuario) ? `Entreno apuntado: ${ev.desc}${min ? `, ${fmt(min, 0)} min` : ""}.` : "No he podido guardar el entreno.");
  }

  // ---- Resumen diario de Salud ----
  if (body.salud) {
    const km = num(body.salud.km), pasos = num(body.salud.pasos);
    if (km == null && pasos == null) return texto("No hay datos de Salud que apuntar.");
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(String(body.salud.fecha ?? "")) ? String(body.salud.fecha) : madrid(ahora).fecha;
    const [y, mo, d] = fecha.split("-").map(Number);
    const t = madridAUtc(y, mo, d, 23, 0);
    // Uno por día: si ya existe, se reemplaza
    const { data: prev } = await admin.from("eventos").select("id,datos").eq("tipo", "nota")
      .gte("t", new Date(madridAUtc(y, mo, d, 0, 0)).toISOString()).lte("t", new Date(madridAUtc(y, mo, d, 23, 59)).toISOString());
    const viejo = (prev ?? []).find((r) => (r.datos as Record<string, unknown>)?.cat === "actividad del día");
    if (viejo) await admin.from("eventos").delete().eq("id", viejo.id);
    const txt = [km != null ? `${fmt(km)} km` : "", pasos != null ? `${fmt(pasos, 0)} pasos` : ""].filter(Boolean).join(" · ");
    const ok = await guardar([{ id: uid(), t, tipo: "nota", cat: "actividad del día", texto: txt, km, pasos, origen: "salud" }], k.usuario);
    return texto(ok ? `Actividad del día apuntada: ${txt}.` : "No he podido guardar la actividad del día.");
  }

  // ---- Mensaje dictado ----
  const msg = String(body.texto ?? "").trim().slice(0, 4000);
  if (!msg) return texto("No te he oído. Prueba otra vez.");
  if (!KEY) return texto("Falta la clave de Claude en Supabase.");

  const [{ data: pf }, { data: evs }, { data: lec }] = await Promise.all([
    admin.from("perfil").select("datos").eq("id", 1).maybeSingle(),
    admin.from("eventos").select("id,t,tipo,datos").gte("t", new Date(ahora - 864e5).toISOString()).lte("t", new Date(ahora + 864e5).toISOString()).order("t"),
    admin.from("lecturas").select("t,v,tr").gte("t", new Date(ahora - 20 * 60e3).toISOString()).order("t", { ascending: false }),
  ]);
  const prof: Perfil = { lo: 70, hi: 180, dia: 4, paso: 1, ...(pf?.datos ?? {}) };
  const previos: Ev[] = (evs ?? []).map(rowAEv);
  const s = lec?.[0] ? { v: lec[0].v as number, tr: LTR[lec[0].tr as number] ?? null, t: new Date(lec[0].t).getTime() } : null;

  const now = madrid(ahora);
  const prompt = `Eres el asistente de registro de una mujer con diabetes tipo 1 en España. Convierte su mensaje (dictado por voz, puede tener errores de transcripción) en eventos para su diario.
Fecha y hora actual: ${now.fecha} ${now.hhmm} (hora de Madrid).
Perfil: rango ${prof.lo}-${prof.hi} mg/dL. Insulina rápida: NovoRapid. Basal: ${prof.basal || "no indicada"}.
${prof.nombre ? "Se llama " + prof.nombre + ".\n" : ""}Rutina habitual: ${prof.rutina || "no indicada"}
${prof.notoma ? "Alimentos que no toma (alergias, intolerancias o gustos): " + prof.notoma + ". Si un plato es dudoso, no supongas que lleva alguno de estos. Si ella dice que lo ha tomado, apúntalo tal cual.\n" : ""}Comidas de siempre (usar estos valores si coinciden): ${prof.alim || "ninguna"}
${alimentosPrompt(prof)}
${s ? `Glucosa actual del sensor: ${s.v} mg/dL${s.tr ? " (" + TRN[s.tr] + ")" : ""} a las ${madrid(s.t).hhmm}. No la registres como evento salvo que ella diga otro valor, y no le preguntes la glucosa.` : ""}

Mensaje: """${msg}"""

Responde SOLO con JSON con esta forma:
{"eventos":[ ... ],"pregunta":string|null,"resumen":string}
Cada evento tiene "tipo" y "hora" ("HH:MM", 24 h; si dice "hace media hora" calcúlala; si no dice hora, usa la actual; si es de ayer añade "ayer":true). Tipos:
- {"tipo":"glucosa","v":mg/dL,"tr":"sube_rapido|sube|estable|baja|baja_rapido"|null}
- {"tipo":"rapida","u":unidades}  (NovoRapid o "rápida")
- {"tipo":"basal","u":unidades}
- ${COMIDA_FMT}
- {"tipo":"hipo","hc":gramos tomados para remontar}
- {"tipo":"actividad","desc":texto,"min":minutos|null,"km":kilómetros|null,"int":"suave|moderada|intensa"|null,"prevista":true si la va a hacer (aún no la ha hecho)}
- {"tipo":"nota","cat":"estrés|enfermedad|regla|sueño|alcohol|cambio de rutina|viaje|otro","texto":texto}
${COMIDA_REGLAS} Si falta un dato clave, pon una sola pregunta corta en "pregunta" y registra igualmente tu mejor estimación. "resumen" es una frase muy corta en español, para leer en voz alta, de lo que has entendido (sin cifras de hidratos). No calcules dosis.`;

  // deno-lint-ignore no-explicit-any
  let r: { eventos?: any[]; pregunta?: string | null; resumen?: string };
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

  let nuevos = (r.eventos ?? []).map((e) => aEvento(e, ahora, prof)).filter(Boolean) as Ev[];
  if (!nuevos.length) return texto(r.pregunta || "No he encontrado nada que apuntar. Prueba a decirlo de otra forma.");

  // Dosis repetida: la misma dosis apuntada hace menos de 20 min (por ejemplo desde la calculadora)
  const avisosDup: string[] = [];
  nuevos = nuevos.filter((e) => {
    if (e.tipo !== "rapida") return true;
    const dup = previos.find((p) => p.tipo === "rapida" && Math.abs(p.t - e.t) < 20 * 60e3 && Math.abs((num(p.u) ?? 0) - (num(e.u) ?? 0)) < 0.01);
    if (dup) { avisosDup.push(`La dosis de ${fmt(num(e.u) ?? 0)} unidades ya estaba apuntada a las ${madrid(dup.t).hhmm}; no la repito.`); return false; }
    return true;
  });
  if (nuevos.length && !(await guardar(nuevos, k.usuario))) return texto("No he podido guardarlo. Prueba otra vez en un momento.");

  // Frase para Siri
  const partes: string[] = [`Apuntado: ${(r.resumen || "lo que me has contado").replace(/\.$/, "")}.`, ...avisosDup];
  const comidas = nuevos.filter((e) => e.tipo === "comida");
  const hc = comidas.reduce((a, e) => a + (num(e.hc) ?? 0), 0);
  if (comidas.length) partes.push(`Unos ${fmt(hc, 0)} gramos de hidratos.`);
  // Donde más falla la estimación: bebidas con azúcar y raciones grandes
  const revisar = comidas.flatMap((e) => ((e.items ?? []) as Record<string, unknown>[]).filter((i) => i.rev).map((i) => String(i.n)));
  if (revisar.length) partes.push(`Revisa en la app la cantidad de ${revisar.join(" y ")}: ahí es donde más me puedo equivocar.`);

  const gMsg = [...nuevos].reverse().find((e) => e.tipo === "glucosa");
  const g = gMsg ? { v: num(gMsg.v)!, tr: (gMsg.tr as string) ?? null } : s ? { v: s.v, tr: s.tr } : null;
  const lo = num(prof.lo) ?? 70;
  if (g) partes.push(`Estás en ${fmt(g.v, 0)}${g.tr ? ", " + TRN[g.tr] : ""}.`);

  const todos = [...previos, ...nuevos];
  const activa = iob(todos, prof, ahora);
  const dosisDicha = nuevos.find((e) => e.tipo === "rapida");
  const act = actividadCerca(todos, ahora);

  if (g && g.v < lo) {
    partes.push(`Estás por debajo de ${lo}: primero remonta. No calculo dosis.`);
  } else if (comidas.length && !dosisDicha) {
    const fr = franja(ahora, prof);
    const ratio = num(prof.ratios?.[fr]);
    if (!ratio || !num(prof.isf) || !num(prof.obj)) {
      partes.push("Para decirte la dosis, rellena tus ratios en Perfil.");
    } else {
      const c = g ? correccion(g.v, g.tr, prof, activa) : null;
      const ejp = num(prof.ej);
      const conEj = !!act.prevista && !!ejp;
      const comida = (hc / ratio) * (conEj ? 1 - ejp! / 100 : 1);
      const paso = num(prof.paso) ?? 1;
      const total = Math.round(Math.max(0, comida + (c ? c.neta : 0)) / paso) * paso;
      partes.push(`Con tu ratio de ${fr} salen ${fmt(total)} unidades${conEj ? `, ya con un ${ejp} % menos por el ejercicio` : ""}${activa > 0.05 ? `, descontando ${fmt(activa)} de insulina activa` : ""}${g ? "" : ", sin corrección porque no tengo tu glucosa"}.`);
      if (g && g.v < 100 && (g.tr === "baja" || g.tr === "baja_rapido")) partes.push("Vas bajando: quizá mejor comer primero.");
    }
  } else if (dosisDicha) {
    partes.push(`Dosis de ${fmt(num(dosisDicha.u) ?? 0)} unidades apuntada.`);
  } else if (g && g.v > (num(prof.hi) ?? 180)) {
    // Alta y sin comida: corrección hasta donde acabará la previsión (la misma que en la app)
    const L = (lec ?? []).map((r) => ({ t: new Date(r.t).getTime(), v: r.v as number, tr: LTR[r.tr as number] ?? null })).reverse();
    if (gMsg) L.push({ t: ahora, v: g.v, tr: g.tr });
    const pv = prever(todos, L, prof, ahora), c = pv ? correccionPrevista(pv, prof) : null;
    if (!pv || !c) partes.push("Para decirte la corrección, rellena tu factor y tu objetivo en Perfil.");
    else if (pv.bajaEn) partes.push(`Con la insulina activa, la previsión ya baja de ${lo} hacia las ${madrid(pv.bajaEn).hhmm}. No corrijas.`);
    else if (c.u > 0) partes.push(`Contando la insulina activa y lo que has comido, acabarías en unos ${r5(Math.min(400, pv.finReal))}. Corrección: ${fmt(c.u)} unidades. Las ves en la app.`);
    else partes.push(`Con la insulina activa ya acabarías en unos ${r5(pv.fin.v)}: no hace falta corregir.`);
  }

  const prevNueva = nuevos.find((e) => e.tipo === "actividad" && e.prevista);
  if (prevNueva) partes.push(`Ejercicio previsto a las ${madrid(prevNueva.t).hhmm}: lo tendré en cuenta en la dosis de antes.`);
  else if (act.hecha && comidas.length) partes.push(`Hiciste ${String(act.hecha.desc || "ejercicio")} a las ${madrid(act.hecha.t).hhmm}: puede que hoy te baje más.`);
  const ultima = previos.filter((e) => e.tipo === "rapida" && e.t <= ahora && ahora - e.t < 2 * 36e5).pop();
  if (ultima && !dosisDicha && comidas.length) partes.push(`Ojo: te pusiste ${fmt(num(ultima.u) ?? 0)} unidades a las ${madrid(ultima.t).hhmm}.`);
  if (g && g.v >= 250) partes.push("Con 250 o más, buen momento para mirar cetonas.");
  if (r.pregunta) partes.push(`Una duda: ${r.pregunta} Si hace falta, corrígelo en la app.`);

  return texto(partes.join(" "));
});
