// Avisos por notificación. Se comprueban tras cada lectura del Libre (cada 5 min).
// Claves VAPID: secretos VAPID_PUBLIC, VAPID_PRIVATE y VAPID_SUBJECT o, si no están, la tabla ajustes_privados
// (vapid_public, vapid_private, vapid_subject). Sin ellas no se envía nada.
import webpush from "npm:web-push@3.6.7";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { actividadCerca, fmt, hoyA, iob, LTR, madrid, num, rowAEv, TR, type Ev, type Perfil } from "./comun.ts";
import { correccionPrevista, hidratosParaNoBajar, prever, r5 } from "./prevision.ts";

let listo = false;
async function claves(admin: SupabaseClient) {
  if (listo) return true;
  let pub = Deno.env.get("VAPID_PUBLIC") ?? "", priv = Deno.env.get("VAPID_PRIVATE") ?? "", subj = Deno.env.get("VAPID_SUBJECT") ?? "";
  if (!pub || !priv) {
    const { data } = await admin.from("ajustes_privados").select("clave,valor").in("clave", ["vapid_public", "vapid_private", "vapid_subject"]);
    const m = Object.fromEntries((data ?? []).map((r) => [r.clave, r.valor]));
    pub = m.vapid_public ?? ""; priv = m.vapid_private ?? ""; subj = subj || m.vapid_subject || "";
  }
  listo = !!(pub && priv);
  if (listo) webpush.setVapidDetails(subj || "https://javiertotesaut-cpu.github.io/glucosa-d/", pub, priv);
  return listo;
}

/** Envía una notificación a todos los móviles suscritos (los de "solo bajadas" se saltan salvo que sea bajada). */
export async function enviarPush(admin: SupabaseClient, a: { titulo: string; texto: string; tag: string; url?: string; bajada?: boolean }) {
  if (!(await claves(admin))) return 0;
  const { data: subs } = await admin.from("push_subs").select("endpoint,sub,solo_bajas");
  const payload = JSON.stringify({ title: a.titulo, body: a.texto, tag: a.tag, url: a.url ?? "./#hoy" });
  let n = 0;
  for (const s of subs ?? []) {
    if (s.solo_bajas && !a.bajada) continue;
    try { await webpush.sendNotification(s.sub, payload, { TTL: 6 * 3600, urgency: a.bajada ? "high" : "normal" }); n++; }
    catch (err) {
      const code = (err as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await admin.from("push_subs").delete().eq("endpoint", s.endpoint);
    }
  }
  return n;
}

type Aviso = { tipo: string; titulo: string; texto: string; bajada?: boolean; espera: number; url?: string };

// Ajustes por defecto (se pueden cambiar en Perfil → Avisos)
const DEF = { activo: true, bajo: true, prevision: true, alto: true, altoUmbral: 200, altoMin: 60, sinComida: true, subida: true, sinSensor: true, basal: true };

export async function comprobarAvisos(admin: SupabaseClient) {
  if (!(await claves(admin))) return { enviados: 0, motivo: "sin claves VAPID" };
  const ahora = Date.now();
  const [{ data: pf }, { data: lec }, { data: evs }, { data: est }, { data: subs }, { data: libre }] = await Promise.all([
    admin.from("perfil").select("datos").eq("id", 1).maybeSingle(),
    admin.from("lecturas").select("t,v,tr").gte("t", new Date(ahora - 3 * 3600e3).toISOString()).order("t"),
    admin.from("eventos").select("id,t,tipo,datos").gte("t", new Date(ahora - 864e5).toISOString()).order("t"),
    admin.from("avisos_estado").select("tipo,ultimo"),
    admin.from("push_subs").select("endpoint,sub,solo_bajas"),
    admin.from("libre_estado").select("ultimo_ok").eq("id", 1).maybeSingle(),
  ]);
  if (!subs?.length) return { enviados: 0, motivo: "nadie suscrito" };
  const prof: Perfil = { lo: 70, hi: 180, ...(pf?.datos ?? {}) };
  const cfg = { ...DEF, ...(prof.avisos ?? {}) };
  if (!cfg.activo) return { enviados: 0, motivo: "avisos apagados" };

  const lo = num(prof.lo) ?? 70;
  const ev: Ev[] = (evs ?? []).map(rowAEv);
  const L = (lec ?? []).map((r) => ({ t: new Date(r.t).getTime(), v: r.v as number, tr: LTR[r.tr as number] ?? null }));
  const ult = L[L.length - 1];
  const fresca = ult && ahora - ult.t < 15 * 60e3;
  const ultimo: Record<string, number> = Object.fromEntries((est ?? []).map((e) => [e.tipo, new Date(e.ultimo).getTime()]));
  const libre_ok = libre?.ultimo_ok ? new Date(libre.ultimo_ok).getTime() : 0;
  const avisos: Aviso[] = [];
  const flecha = (tr: string | null) => (tr ? " " + TR[tr] : "");
  // Previsión de las próximas 3 h con lo apuntado (la misma que se ve en la app)
  const pv = fresca ? prever(ev, L, prof, ahora) : null;
  const ac = actividadCerca(ev, ahora), ejercicio = !!(ac.prevista || ac.hecha);

  // Pendiente (mg/dL por minuto) con las lecturas de los últimos 15 min
  let pendiente = 0;
  if (fresca) {
    const r = L.filter((p) => p.t >= ult.t - 15 * 60e3);
    if (r.length >= 2) {
      const mt = r.reduce((a, p) => a + p.t, 0) / r.length, mv = r.reduce((a, p) => a + p.v, 0) / r.length;
      const den = r.reduce((a, p) => a + (p.t - mt) ** 2, 0);
      if (den > 0) pendiente = r.reduce((a, p) => a + (p.t - mt) * (p.v - mv), 0) / den * 60e3;
    }
  }

  if (fresca && cfg.bajo && ult.v < lo) {
    avisos.push({ tipo: "bajo", titulo: `Baja: ${ult.v}${flecha(ult.tr)}`, texto: "Estás por debajo de tu rango. Toma algo y vuelve a mirar en 15 minutos.", bajada: true, espera: 20 });
  } else if (fresca && cfg.prevision && pendiente < -0.5 && ult.v + pendiente * 20 < lo) {
    const min = Math.max(5, Math.round((ult.v - lo) / -pendiente));
    avisos.push({ tipo: "prevision", titulo: `Bajando: ${ult.v}${flecha(ult.tr)}`, texto: `Al ritmo actual bajarás de ${lo} en unos ${min} minutos.`, bajada: true, espera: 30 });
  } else if (fresca && cfg.prevision && pv?.bajaEn && pv.bajaEn - ahora <= (ejercicio ? 90 : 60) * 60e3) {
    // La previsión (insulina activa, comidas, ritmo del sensor) baja del rango antes de que lo diga la flecha
    const g = hidratosParaNoBajar(pv, prof, ahora);
    const act = iob(ev, prof, ahora);
    const causa = [act > 0.3 ? `las ${fmt(act)} u de insulina activa` : "", ejercicio ? "el ejercicio" : ""].filter(Boolean).join(" y ");
    avisos.push({ tipo: "prevision", titulo: `Va a bajar: ${ult.v}${flecha(ult.tr)}`,
      texto: `${causa ? `Con ${causa}, l` : "L"}a previsión baja de ${lo} hacia las ${madrid(pv.bajaEn).hhmm}.${g ? ` Para evitarlo, unos ${g} g de hidratos.` : ""}`,
      bajada: true, espera: 45 });
  }

  if (fresca && cfg.alto && ult.v >= cfg.altoUmbral && pendiente >= -0.3) {
    const ventana = L.filter((p) => p.t >= ahora - cfg.altoMin * 60e3);
    const todaAlta = ventana.length >= 3 && ventana[0].t <= ahora - (cfg.altoMin - 10) * 60e3 && ventana.every((p) => p.v >= cfg.altoUmbral);
    const rapidaReciente = ev.some((e) => e.tipo === "rapida" && ahora - e.t < 60 * 60e3);
    if (todaAlta && !rapidaReciente) {
      // La corrección se calcula en la app con la previsión (cuenta la comida que aún sube), así el número es siempre el mismo
      avisos.push({ tipo: "alto", titulo: `Alta: ${ult.v}${flecha(ult.tr)}`, texto: `Llevas más de ${cfg.altoMin} min por encima de ${cfg.altoUmbral}. Toca para ver la corrección y cómo irás.`, espera: 90, url: "./#hoy" });
    }
  }

  // Va a subir y lo apuntado no basta para volver al objetivo: se avisa con la corrección (la misma que da la app)
  let avisoSubida = false;
  const hiP = num(prof.hi) ?? 180;
  const rapida60 = ev.some((e) => e.tipo === "rapida" && e.t <= ahora && ahora - e.t < 60 * 60e3);
  if (fresca && cfg.subida && pv && !rapida60 && !pv.bajaEn && pv.max.v > hiP + 20) {
    const c = correccionPrevista(pv, prof);
    if (c && c.u >= 1) {
      avisoSubida = true;
      const comida = [...ev].reverse().find((e) => e.tipo === "comida" && e.t >= ahora - 2.5 * 3600e3 && e.t <= ahora);
      const sinInsulina = comida && !ev.some((e) => e.tipo === "rapida" && e.t >= comida.t - 30 * 60e3);
      const porque = sinInsulina ? `Comiste a las ${madrid(comida!.t).hhmm} y no veo insulina apuntada. ` : "";
      avisos.push({ tipo: "subida", titulo: `Va a subir: ${ult.v}${flecha(ult.tr)}`,
        texto: `${porque}La previsión llega a unos ${r5(pv.max.v)} hacia las ${madrid(pv.max.t).hhmm}. Con tus números, corrección de unas ${fmt(c.u)} u. Toca para verla.`,
        espera: 90, url: "./#hoy" });
    }
  }
  // Subiendo rápido sin insulina que lo frene (por si falta algún dato de Perfil para la previsión)
  if (fresca && cfg.subida && !avisoSubida) {
    const hi = num(prof.hi) ?? 180;
    const sube = pendiente >= 1 || ((ult.tr === "sube" || ult.tr === "sube_rapido") && pendiente >= 0.5);
    const act = iob(ev, prof, ahora);
    const rapidaReciente = ev.some((e) => e.tipo === "rapida" && ahora - e.t < 90 * 60e3);
    if (sube && ult.v > lo + 20 && ult.v + pendiente * 30 > hi && act < 0.5 && !rapidaReciente) {
      avisoSubida = true;
      const comida = [...ev].reverse().find((e) => (e.tipo === "comida" || e.tipo === "hipo") && e.t >= ahora - 2.5 * 3600e3 && e.t <= ahora);
      const cuando = ult.v >= hi ? `Ya estás por encima de ${hi}.` : `A este ritmo pasarás de ${hi} hacia las ${madrid(ahora + ((hi - ult.v) / pendiente) * 60e3).hhmm}.`;
      const porque = comida
        ? `Comiste a las ${madrid(comida.t).hhmm} y no veo insulina apuntada.`
        : "No hay insulina activa. ¿Has comido algo? Apúntalo y te saco la dosis.";
      avisos.push({ tipo: "subida", titulo: `Subiendo: ${ult.v}${flecha(ult.tr)}`, texto: `Subes unos ${Math.round(pendiente * 15)} mg/dL cada 15 min. ${cuando} ${porque}`, espera: 60, url: "./#hoy" });
    }
  }

  if (fresca && cfg.sinComida && !avisoSubida) {
    const hace1h = L.filter((p) => p.t >= ahora - 60 * 60e3);
    const min = hace1h.reduce((m, p) => (p.v < m.v ? p : m), hace1h[0] ?? ult);
    const comio = ev.some((e) => (e.tipo === "comida" || e.tipo === "hipo") && e.t >= ahora - 2.5 * 3600e3);
    if (min && ult.v - min.v >= 50 && ult.v > lo + 30 && !comio) {
      avisos.push({ tipo: "sinComida", titulo: `Subida: ${ult.v}${flecha(ult.tr)}`, texto: `¿Has comido algo hacia las ${madrid(min.t).hhmm}? Toca para apuntarlo.`, espera: 180 });
    }
  }

  if (cfg.sinSensor && libre_ok && (!ult || ahora - ult.t > 30 * 60e3) && ahora - libre_ok < 7 * 864e5) {
    const desde = ult ? madrid(ult.t).hhmm : "hace tiempo";
    avisos.push({ tipo: "sinSensor", titulo: "Sin datos del sensor", texto: `No llegan lecturas del Libre desde las ${desde}. Mira la app del Libre.`, espera: 180 });
  }

  if (cfg.basal && prof.basal_hora) {
    const t = hoyA(prof.basal_hora, ahora);
    const yaHoy = ev.some((e) => e.tipo === "basal" && madrid(e.t).fecha === madrid(ahora).fecha);
    const avisadoHoy = ultimo.basal && madrid(ultimo.basal).fecha === madrid(ahora).fecha;
    if (t && ahora >= t + 30 * 60e3 && !yaHoy && !avisadoHoy) {
      const u = num(prof.basal_u);
      avisos.push({ tipo: "basal", titulo: "Basal de hoy", texto: `No veo apuntada la basal${u ? ` (${fmt(u)} u)` : ""}. Toca para confirmarla.`, espera: 0, url: "./#hoy" });
    }
  }

  // "Va a subir" ya lleva la corrección: no repetir con "Alta"
  if (avisos.some((a) => a.tipo === "subida")) avisos.splice(0, avisos.length, ...avisos.filter((a) => a.tipo !== "alto"));

  let enviados = 0;
  for (const a of avisos) {
    if (a.espera && ultimo[a.tipo] && ahora - ultimo[a.tipo] < a.espera * 60e3) continue;
    const payload = JSON.stringify({ title: a.titulo, body: a.texto, tag: a.tipo, url: a.url ?? "./#hoy" });
    for (const s of subs) {
      if (s.solo_bajas && !a.bajada) continue;
      try { await webpush.sendNotification(s.sub, payload, { TTL: 600, urgency: a.bajada ? "high" : "normal" }); enviados++; }
      catch (err) {
        const code = (err as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) await admin.from("push_subs").delete().eq("endpoint", s.endpoint);
      }
    }
    await admin.from("avisos_estado").upsert({ tipo: a.tipo, ultimo: new Date(ahora).toISOString(), texto: a.texto });
  }
  return { enviados };
}
