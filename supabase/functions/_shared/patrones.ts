// Patrones: busca solo lo que se repite en las bajadas y subidas (por hora del día, después de entrenar,
// después de cada comida, con alimentos concretos y rebotes tras una bajada).
// Es pura cuenta sobre lo que ha pasado: no propone dosis, unidades ni ratios.
import { franja, madrid, num, TZ, type Ev, type Perfil } from "./comun.ts";

export type Lectura = { t: number; v: number };
export type Patron = {
  clave: string;
  tipo: "bajada" | "subida";
  titulo: string;
  texto: string;
  dias: string[];   // fechas (Madrid) en que pasó
  veces: number;    // cuántas veces pasó
  de: number | null; // de cuántas ocasiones (si aplica)
  ultima: number;   // última vez que pasó (ms)
  fuerza: number;   // para ordenar
};

const H = 3600e3, MIN = 60e3, DIA = 864e5;

// Franjas del día con nombre para las frases
const FRANJAS: { k: string; txt: string; h0: number; h1: number }[] = [
  { k: "madrugada", txt: "de madrugada", h0: 0, h1: 6 },
  { k: "manana", txt: "por la mañana", h0: 6, h1: 12 },
  { k: "mediodia", txt: "a mediodía", h0: 12, h1: 16 },
  { k: "tarde", txt: "por la tarde", h0: 16, h1: 21 },
  { k: "noche", txt: "por la noche", h0: 21, h1: 24 },
];
const franjaDe = (ms: number) => { const h = madrid(ms).h; return FRANJAS.find((f) => h >= f.h0 && h < f.h1)!; };
const COMIDAS: Record<string, string> = { desayuno: "del desayuno", comida: "de la comida", merienda: "de la merienda", cena: "de la cena" };

const diaCorto = (ms: number) =>
  new Intl.DateTimeFormat("es-ES", { timeZone: TZ, weekday: "short", day: "numeric" }).format(new Date(ms)).replace(".", "").replace(",", "");
const hora = (ms: number) => madrid(ms).hhmm;
const lista = (xs: string[]) => (xs.length <= 1 ? xs.join("") : xs.slice(0, -1).join(", ") + " y " + xs[xs.length - 1]);
const tiempo = (ms: number) => {
  const m = Math.round(ms / MIN / 15) * 15;
  if (m < 60) return `${Math.max(15, m)} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
};
const media = (a: number[]) => a.reduce((x, y) => x + y, 0) / (a.length || 1);
const vecesTxt = (n: number) => (n === 1 ? "1 vez" : `${n} veces`);

type Episodio = { ini: number; fin: number; ext: number; n: number };

/** Tramos seguidos por debajo (o por encima) de un valor. Si vuelve a pasar en menos de `hueco` es el mismo tramo. */
function episodios(L: Lectura[], fuera: (v: number) => boolean, peor: (a: number, b: number) => number, hueco = 15 * MIN) {
  const out: Episodio[] = [];
  let cur: Episodio | null = null;
  for (const p of L) {
    if (!fuera(p.v)) continue;
    if (cur && p.t - cur.fin <= hueco) { cur.fin = p.t; cur.ext = peor(cur.ext, p.v); cur.n++; }
    else { cur = { ini: p.t, fin: p.t, ext: p.v, n: 1 }; out.push(cur); }
  }
  return out;
}

/** Lecturas en un intervalo (L ordenada por tiempo) */
function entre(L: Lectura[], a: number, b: number) {
  let lo = 0, hi = L.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (L[m].t < a) lo = m + 1; else hi = m; }
  const out: Lectura[] = [];
  for (let i = lo; i < L.length && L[i].t <= b; i++) out.push(L[i]);
  return out;
}
function cerca(L: Lectura[], t: number) {
  const a = entre(L, t - 20 * MIN, t + 10 * MIN);
  let b: Lectura | null = null;
  for (const p of a) if (!b || Math.abs(p.t - t) < Math.abs(b.t - t)) b = p;
  return b;
}

export function detectarPatrones(lecturas: Lectura[], eventos: Ev[], prof: Perfil, ahora = Date.now()): Patron[] {
  const lo = num(prof.lo) ?? 70, hi = num(prof.hi) ?? 180;
  const L = [...lecturas].sort((a, b) => a.t - b.t);
  const ev = [...eventos].sort((a, b) => a.t - b.t);
  const d14 = ahora - 14 * DIA, d28 = ahora - 28 * DIA;
  const out: Patron[] = [];

  // Bajadas: al menos 2 lecturas bajo el rango, o una muy baja (no cuenta un pico suelto del sensor)
  const bajadas = episodios(L, (v) => v < lo, Math.min).filter((e) => e.n >= 2 || e.ext < lo - 10);
  // Subidas: al menos 45 min por encima del rango, o por encima de 250
  const subidas = episodios(L, (v) => v > hi, Math.max, 20 * MIN).filter((e) => e.fin - e.ini >= 45 * MIN || e.ext > 250);
  const fechasConDatos = (desde: number, f?: (t: number) => boolean) =>
    new Set(entre(L, desde, ahora).filter((p) => !f || f(p.t)).map((p) => madrid(p.t).fecha));

  // 1) Bajadas a la misma hora del día (3 días o más en 2 semanas)
  for (const f of FRANJAS) {
    const eps = bajadas.filter((e) => e.ini >= d14 && franjaDe(e.ini).k === f.k);
    const dias = [...new Map(eps.map((e) => [madrid(e.ini).fecha, e])).values()];
    if (dias.length < 3) continue;
    const conDatos = fechasConDatos(d14, (t) => franjaDe(t).k === f.k).size;
    const minimo = Math.min(...eps.map((e) => e.ext));
    out.push({
      clave: `bajada-hora-${f.k}`, tipo: "bajada", titulo: `Bajadas ${f.txt}`,
      texto: `Has bajado de ${lo} ${f.txt} ${dias.length} días de los últimos 14 (${lista(dias.map((e) => `${diaCorto(e.ini)} a las ${hora(e.ini)}`))}). La más baja, ${minimo}.`,
      dias: dias.map((e) => madrid(e.ini).fecha), veces: dias.length, de: conDatos || null, ultima: Math.max(...eps.map((e) => e.ini)),
      fuerza: 10 + dias.length,
    });
  }

  // 2) Subidas largas a la misma hora del día (4 días o más en 2 semanas y al menos 4 de cada 10 días con datos)
  for (const f of FRANJAS) {
    const eps = subidas.filter((e) => e.ini >= d14 && franjaDe(e.ini).k === f.k);
    const dias = [...new Map(eps.map((e) => [madrid(e.ini).fecha, e])).values()];
    const conDatos = fechasConDatos(d14, (t) => franjaDe(t).k === f.k).size;
    if (dias.length < 4 || dias.length < conDatos * 0.4) continue;
    const pico = Math.round(media(dias.map((e) => e.ext)));
    const dur = media(dias.map((e) => e.fin - e.ini));
    out.push({
      clave: `subida-hora-${f.k}`, tipo: "subida", titulo: `Subidas ${f.txt}`,
      texto: `${dias.length} de los últimos ${conDatos} días has estado por encima de ${hi} ${f.txt}, unas ${tiempo(dur)} de media y con pico medio de ${pico} (${lista(dias.slice(-5).map((e) => diaCorto(e.ini)))}).`,
      dias: dias.map((e) => madrid(e.ini).fecha), veces: dias.length, de: conDatos || null, ultima: Math.max(...eps.map((e) => e.ini)),
      fuerza: 5 + dias.length,
    });
  }

  // 3) Bajadas después de hacer ejercicio (en las 12 h siguientes), por la hora a la que entrena
  const actividades = ev.filter((e) => e.tipo === "actividad" && !e.prevista && e.t >= d14 && e.t <= ahora - 2 * H)
    .map((e) => {
      const fin = e.t + Math.max(0, (num(e.min) ?? 0) * MIN);
      if (entre(L, e.t, e.t + 12 * H).length < 8) return null; // sin datos del sensor no se puede saber
      const b = bajadas.find((x) => x.ini >= e.t && x.ini <= fin + 12 * H);
      return { e, f: franjaDe(e.t), b };
    }).filter((x): x is NonNullable<typeof x> => !!x);
  const grupoEj = (xs: typeof actividades, clave: string, cuando: string) => {
    const con = xs.filter((x) => x.b);
    if (con.length < 2 || con.length / xs.length < 0.5) return false;
    const tras = media(con.map((x) => x.b!.ini - x.e.t));
    const nocturnas = con.filter((x) => madrid(x.b!.ini).h < 7 || madrid(x.b!.ini).h >= 23).length;
    out.push({
      clave, tipo: "bajada", titulo: `Bajadas después de entrenar${cuando ? " " + cuando : ""}`,
      texto: `${con.length} de las ${xs.length} veces que hiciste ejercicio${cuando ? " " + cuando : ""} bajaste de ${lo} después, de media unas ${tiempo(tras)} más tarde` +
        `${nocturnas >= 2 ? `, ${nocturnas === con.length ? "todas" : nocturnas} ya de noche` : ""} (${con.slice(-4).map((x) => `${diaCorto(x.e.t)}: ${String(x.e.desc || "ejercicio").toLowerCase().slice(0, 25)} a las ${hora(x.e.t)}, ${x.b!.ext} a las ${hora(x.b!.ini)}`).join("; ")}).`,
      dias: con.map((x) => madrid(x.e.t).fecha), veces: con.length, de: xs.length, ultima: Math.max(...con.map((x) => x.b!.ini)),
      fuerza: 20 + con.length,
    });
    return true;
  };
  let algunaFranja = false;
  for (const f of FRANJAS) {
    const xs = actividades.filter((x) => x.f.k === f.k);
    if (xs.length >= 2 && grupoEj(xs, `bajada-ejercicio-${f.k}`, f.txt)) algunaFranja = true;
  }
  if (!algunaFranja && actividades.length >= 3) grupoEj(actividades, "bajada-ejercicio", "");

  // Comidas con lecturas suficientes para saber qué pasó después
  const comidas = ev.filter((e) => e.tipo === "comida" && e.t >= d28 && e.t <= ahora - 3 * H).map((e) => {
    const desp = entre(L, e.t + 10 * MIN, e.t + 3 * H);
    if (desp.length < 4) return null;
    const antes = cerca(L, e.t);
    const pico = desp.reduce((m, p) => (p.v > m.v ? p : m), desp[0]);
    const baja = bajadas.find((x) => x.ini >= e.t + 90 * MIN && x.ini <= e.t + 5 * H);
    const sube = pico.v > hi && (!antes || pico.v - antes.v >= 50);
    return { e, f: franja(e.t, prof), antes, pico, sube, baja };
  }).filter((x): x is NonNullable<typeof x> => !!x);

  // 4) Subidas después de una comida del día (3 días o más y al menos la mitad de las veces, en 2 semanas)
  for (const k of Object.keys(COMIDAS)) {
    const xs = comidas.filter((x) => x.e.t >= d14 && x.f === k);
    const con = xs.filter((x) => x.sube);
    const dias = new Set(con.map((x) => madrid(x.e.t).fecha));
    if (dias.size < 3 || con.length / xs.length < 0.5) continue;
    const pico = Math.round(media(con.map((x) => x.pico.v)));
    const tras = media(con.map((x) => x.pico.t - x.e.t));
    out.push({
      clave: `subida-comida-${k}`, tipo: "subida", titulo: `Subidas después ${COMIDAS[k]}`,
      texto: `Después ${COMIDAS[k]} subiste por encima de ${hi} en ${con.length} de ${xs.length} veces, con pico medio de ${pico} unas ${tiempo(tras)} después (${lista(con.slice(-5).map((x) => diaCorto(x.e.t)))}).`,
      dias: [...dias], veces: con.length, de: xs.length, ultima: Math.max(...con.map((x) => x.pico.t)),
      fuerza: 8 + con.length,
    });
  }

  // 5) Bajadas después de una comida del día (entre 1 h 30 y 5 h después; 3 días o más)
  for (const k of Object.keys(COMIDAS)) {
    const xs = comidas.filter((x) => x.e.t >= d14 && x.f === k);
    const con = xs.filter((x) => x.baja);
    const dias = new Set(con.map((x) => madrid(x.e.t).fecha));
    if (dias.size < 3 || con.length / xs.length < 0.4) continue;
    const tras = media(con.map((x) => x.baja!.ini - x.e.t));
    out.push({
      clave: `bajada-comida-${k}`, tipo: "bajada", titulo: `Bajadas después ${COMIDAS[k]}`,
      texto: `Después ${COMIDAS[k]} bajaste de ${lo} en ${con.length} de ${xs.length} veces, de media unas ${tiempo(tras)} más tarde (${lista(con.slice(-5).map((x) => `${diaCorto(x.e.t)} hasta ${x.baja!.ext}`))}).`,
      dias: [...dias], veces: con.length, de: xs.length, ultima: Math.max(...con.map((x) => x.baja!.ini)),
      fuerza: 15 + con.length,
    });
  }

  // 6) Alimentos concretos que la suben (4 semanas; al menos 2 veces y 2 de cada 3)
  const porAlimento = new Map<string, typeof comidas>();
  for (const x of comidas) {
    const claves = new Set(((x.e.items as { clave?: string }[] | undefined) ?? []).map((i) => String(i.clave ?? "").trim().toLowerCase()).filter((c) => c.length >= 3));
    for (const c of claves) { if (!porAlimento.has(c)) porAlimento.set(c, []); porAlimento.get(c)!.push(x); }
  }
  for (const [c, xs] of porAlimento) {
    const con = xs.filter((x) => x.sube);
    if (con.length < 2 || con.length / xs.length < 0.66) continue;
    const pico = Math.round(media(con.map((x) => x.pico.v)));
    out.push({
      clave: `subida-alimento-${c}`, tipo: "subida", titulo: `Subidas con ${c}`,
      texto: `${con.length === xs.length ? `Las ${xs.length} veces` : `${con.length} de las ${xs.length} veces`} que has tomado ${c} en las últimas 4 semanas subiste por encima de ${hi}, con pico medio de ${pico} (${lista(con.slice(-5).map((x) => `${diaCorto(x.e.t)}${x.antes ? ` de ${x.antes.v} a ${x.pico.v}` : ` hasta ${x.pico.v}`}`))}).`,
      dias: [...new Set(con.map((x) => madrid(x.e.t).fecha))], veces: con.length, de: xs.length, ultima: Math.max(...con.map((x) => x.pico.t)),
      fuerza: 6 + con.length,
    });
  }

  // 7) Rebote: después de una bajada acaba por encima del rango en menos de 3 h
  const bajRec = bajadas.filter((b) => b.ini >= d14 && b.fin <= ahora - 3 * H);
  const rebotes = bajRec.map((b) => {
    const d = entre(L, b.fin, b.fin + 3 * H);
    const m = d.reduce<Lectura | null>((a, p) => (!a || p.v > a.v ? p : a), null);
    return m && m.v > hi ? { b, m } : null;
  }).filter((x): x is NonNullable<typeof x> => !!x);
  if (rebotes.length >= 3 && rebotes.length / bajRec.length >= 0.4) {
    out.push({
      clave: "subida-rebote", tipo: "subida", titulo: "Subidas después de una bajada",
      texto: `${rebotes.length} de tus ${bajRec.length} bajadas de las últimas 2 semanas acabaron por encima de ${hi} en menos de 3 h (${lista(rebotes.slice(-5).map((x) => `${diaCorto(x.b.ini)} de ${x.b.ext} a ${x.m.v}`))}).`,
      dias: [...new Set(rebotes.map((x) => madrid(x.b.ini).fecha))], veces: rebotes.length, de: bajRec.length, ultima: Math.max(...rebotes.map((x) => x.m.t)),
      fuerza: 7 + rebotes.length,
    });
  }

  // Sin repetir lo mismo con otras palabras: si las bajadas "por la noche" son casi siempre las de después de entrenar,
  // o las subidas "con pan" son las del desayuno, se queda solo la explicación más concreta.
  const solapa = (a: Patron, b: Patron) => a.dias.filter((d) => b.dias.includes(d)).length / (a.dias.length || 1) >= 0.7;
  const tapa = (p: Patron, prefijos: string[]) => out.some((q) => q !== p && q.tipo === p.tipo && prefijos.some((x) => q.clave.startsWith(x)) && solapa(p, q));
  const final = out.filter((p) =>
    p.clave.includes("-hora-") ? !tapa(p, ["bajada-ejercicio", "subida-comida-", "bajada-comida-", "subida-alimento-", "subida-rebote"])
      : p.clave.startsWith("subida-alimento-") ? !tapa(p, ["subida-comida-"])
      : true);
  return final.sort((a, b) => b.fuerza - a.fuerza);
}
