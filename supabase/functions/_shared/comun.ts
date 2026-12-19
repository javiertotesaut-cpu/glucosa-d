// Utilidades comunes de las funciones: hora de Madrid, números y la misma cuenta que la calculadora de la app.
export const TZ = "Europe/Madrid";
export const TR: Record<string, string> = { sube_rapido: "↑", sube: "↗", estable: "→", baja: "↘", baja_rapido: "↓" };
export const TRN: Record<string, string> = { sube_rapido: "subiendo rápido", sube: "subiendo", estable: "estable", baja: "bajando", baja_rapido: "bajando rápido" };
export const LTR: Record<number, string> = { 1: "baja_rapido", 2: "baja", 3: "estable", 4: "sube", 5: "sube_rapido" };
export const FR = ["desayuno", "comida", "merienda", "cena"];
export const HORAS: Record<string, string> = { desayuno: "06:00", comida: "12:30", merienda: "17:00", cena: "20:00" };

export const num = (v: unknown): number | null => {
  if (v === "" || v == null) return null;
  const n = parseFloat(String(v).replace(",", "."));
  return isFinite(n) ? n : null;
};
export const fmt = (n: number, d = 1) => (Math.round(n * 10 ** d) / 10 ** d).toLocaleString("es-ES");
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

export async function sha256(s: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export function madrid(ms: number) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, fecha: `${p.year}-${p.month}-${p.day}`, hhmm: `${p.hour}:${p.minute}` };
}
export function madridAUtc(y: number, mo: number, d: number, h: number, mi: number) {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const m = madrid(guess);
  return guess - (Date.UTC(m.y, m.mo - 1, m.d, m.h, m.mi) - guess);
}
/** Instante de hoy (Madrid) a la hora "HH:MM" */
export function hoyA(hhmm: string, ahora = Date.now()) {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm ?? ""); if (!m) return null;
  const h = madrid(ahora); return madridAUtc(h.y, h.mo, h.d, +m[1], +m[2]);
}

export type Ev = { id: string; t: number; tipo: string; [k: string]: unknown };
// deno-lint-ignore no-explicit-any
export type Perfil = Record<string, any>;

export const rowAEv = (r: { id: string; t: string; tipo: string; datos: Record<string, unknown> | null }): Ev =>
  ({ ...(r.datos ?? {}), id: r.id, t: new Date(r.t).getTime(), tipo: r.tipo });
export const evAFila = ({ id, t, tipo, ...datos }: Ev, autor?: string) =>
  ({ id, t: new Date(t).toISOString(), tipo, datos, ...(autor ? { autor } : {}) });

export function franja(ahora: number, prof: Perfil) {
  const { h, mi } = madrid(ahora); const mins = h * 60 + mi;
  let f = "cena", best = -1;
  for (const k of FR) {
    const m = /^(\d{1,2}):(\d{2})/.exec(prof.horas?.[k] || HORAS[k]); if (!m) continue;
    const v = +m[1] * 60 + +m[2]; if (v <= mins && v > best) { best = v; f = k; }
  }
  return f;
}

/** Insulina activa con caída lineal, como la app */
export function iob(evs: Ev[], prof: Perfil, ahora = Date.now()) {
  const dia = (num(prof.dia) ?? 4) * 3600e3;
  return evs.filter((e) => e.tipo === "rapida" && e.t <= ahora && e.t > ahora - dia)
    .reduce((a, e) => a + (num(e.u) ?? 0) * Math.max(0, 1 - (ahora - e.t) / dia), 0);
}

/** Corrección neta (descontando insulina activa) redondeada a la pluma. null si faltan datos de Perfil. */
export function correccion(g: number, tr: string | null, prof: Perfil, activa: number) {
  const isf = num(prof.isf), obj = num(prof.obj), paso = num(prof.paso) ?? 1;
  if (!isf || !obj) return null;
  const ta = tr ? num(prof.trend?.[tr]) ?? 0 : 0;
  const bruta = (g + ta - obj) / isf;
  const neta = bruta > 0 ? Math.max(0, bruta - activa) : bruta;
  return { bruta, neta, redondeada: Math.max(0, Math.round(neta / paso) * paso) };
}

/** ¿Hay actividad reciente o prevista que conviene tener en cuenta? */
export function actividadCerca(evs: Ev[], ahora = Date.now()) {
  const prevista = evs.find((e) => e.tipo === "actividad" && e.prevista && e.t >= ahora - 30 * 60e3 && e.t <= ahora + 2 * 3600e3);
  const hecha = evs.filter((e) => e.tipo === "actividad" && !e.prevista && e.t <= ahora && e.t >= ahora - 8 * 3600e3 &&
    (e.int === "moderada" || e.int === "intensa" || (num(e.min) ?? 0) >= 30 || (num(e.km) ?? 0) >= 3)).pop();
  return { prevista, hecha };
}
