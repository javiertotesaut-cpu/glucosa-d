// Previsión de las próximas horas: la misma cuenta que la app (docs/index.html, función prever).
// Glucosa actual + insulina que aún actúa (sensibilidad, curva de rápida con pico a 75 min y la duración de Perfil)
// + hidratos que aún se absorben (sensibilidad ÷ ratio de esa franja) + el ritmo del sensor en la primera media hora.
import { franja, num, type Ev, type Perfil } from "./comun.ts";

export type Lectura = { t: number; v: number; tr: string | null };
export type Prevision = { pts: { t: number; v: number }[]; h: number[]; fin: { t: number; v: number }; min: { t: number; v: number }; max: { t: number; v: number }; bajaEn: number | null; g0: number; gt: number; minReal: number; finReal: number };

const VEL: Record<string, number> = { sube_rapido: 2.5, sube: 1.5, estable: 0, baja: -1.5, baja_rapido: -2.5 };

export function curvaInsulina(dia: number) {
  const td = dia / 60e3, tp = Math.min(75, td * 0.3), tau = tp * (1 - tp / td) / (1 - 2 * tp / td), a = 2 * tau / td;
  const S = 1 / (1 - a + (1 + a) * Math.exp(-td / tau));
  return (x: number) => {
    if (x <= 0) return 0; if (x >= 1) return 1; const t = x * td;
    return S * (1 - a) * ((t * t / (tau * td * (1 - a)) - t / tau - 1) * Math.exp(-t / tau) + 1);
  };
}
export const curvaHidratos = (x: number) => x <= 0 ? 0 : x < 0.5 ? 2 * x * x : x < 1 ? 1 - 2 * (1 - x) ** 2 : 1;

function velocidad(L: Lectura[], at: number) {
  const S = L.filter((p) => p.t <= at && p.t >= at - 20 * 60e3);
  if (S.length >= 3 && S[S.length - 1].t - S[0].t >= 10 * 60e3) {
    const n = S.length, mx = S.reduce((a, p) => a + p.t, 0) / n, my = S.reduce((a, p) => a + p.v, 0) / n;
    let sxy = 0, sxx = 0; for (const p of S) { sxy += (p.t - mx) * (p.v - my); sxx += (p.t - mx) ** 2; }
    if (sxx > 0) return sxy / sxx * 60e3;
  }
  const u = S[S.length - 1]; return u?.tr ? VEL[u.tr] : null;
}

/** null si falta la sensibilidad o no hay lectura de los últimos 20 min */
export function prever(evs: Ev[], L: Lectura[], prof: Perfil, at = Date.now(), extra: Ev[] = []): Prevision | null {
  const isf = num(prof.isf); if (!isf) return null;
  const g = L.filter((p) => p.t <= at).pop(); if (!g || at - g.t > 20 * 60e3) return null;
  const g0 = g.v, gt = g.t;
  const dia = (num(prof.dia) ?? 4) * 36e5, absC = (num(prof.abs) ?? 3) * 36e5, FI = curvaInsulina(dia);
  type C = { t: number; k: number; d: number; F: (x: number) => number };
  const comp = (e: Ev): C | null => {
    const u = num(e.u), hc = num(e.hc);
    if (e.tipo === "rapida" && u) return { t: e.t, k: -u * isf, d: dia, F: FI };
    if ((e.tipo === "comida" || e.tipo === "hipo") && hc) {
      const r = num(prof.ratios?.[(e.fr as string) || franja(e.t, prof)]); if (!r) return null;
      return { t: e.t, k: hc * isf / r, d: e.tipo === "hipo" ? 36e5 : absC, F: curvaHidratos };
    }
    return null;
  };
  const real = evs.filter((e) => e.t <= at && e.t > at - Math.max(dia, absC)).map(comp).filter((c): c is C => !!c);
  const todo = [...real, ...extra.map(comp).filter((c): c is C => !!c)];
  const ef = (Cs: C[], t: number) => Cs.reduce((s, c) => s + c.k * (c.F((t - c.t) / c.d) - c.F((gt - c.t) / c.d)), 0);
  const vObs = velocidad(L, gt);
  const ex = vObs == null ? 0 : Math.max(-4, Math.min(4, vObs - ef(real, gt + 5 * 60e3) / 5));
  const mom = (t: number) => { const m = Math.max(0, Math.min(30, (t - gt) / 60e3)); return ex * (m - m * m / 60); };
  const raw = (t: number) => g0 + ef(todo, t) + mom(t), val = (t: number) => Math.max(39, Math.min(400, raw(t)));
  const pts: { t: number; v: number }[] = []; for (let m = 0; m <= 180; m += 5) { const t = at + m * 60e3; pts.push({ t, v: val(t) }); }
  const tEnd = Math.max(at, ...todo.map((c) => c.t + c.d));
  const lo = num(prof.lo) ?? 70, baja = pts.find((p) => p.v < lo);
  const min = pts.reduce((a, p) => p.v < a.v ? p : a), max = pts.reduce((a, p) => p.v > a.v ? p : a);
  return { pts, h: [60, 120, 180].map((m) => pts[m / 5].v), fin: { t: tEnd, v: val(tEnd) }, min, max, bajaEn: baja ? baja.t : null, g0, gt, finReal: raw(tEnd),
    minReal: Math.min(raw(tEnd), ...pts.map((p) => raw(p.t))) }; // sin recortar a 39: para calcular los hidratos
}

/** Hidratos para no bajar del rango (quedar unos 15 por encima del mínimo previsto), con el ratio de ahora */
export function hidratosParaNoBajar(p: Prevision, prof: Perfil, ahora = Date.now()) {
  const isf = num(prof.isf), ratio = num(prof.ratios?.[franja(ahora, prof)]), lo = num(prof.lo) ?? 70;
  if (!isf || !ratio) return null;
  return Math.max(10, Math.ceil((lo + 15 - p.minReal) / (isf / ratio) / 5) * 5);
}

/** Corrección hasta donde acabará la previsión (como "Solo corrección" en la app). null si faltan datos de Perfil. */
export function correccionPrevista(p: Prevision, prof: Perfil) {
  const isf = num(prof.isf), obj = num(prof.obj), paso = num(prof.paso) ?? 1;
  if (!isf || !obj) return null;
  if (p.bajaEn) return { u: 0, bruta: 0 };
  const bruta = (p.finReal - obj) / isf;
  return { bruta, u: Math.max(0, Math.round(bruta / paso) * paso) };
}
export const r5 = (v: number) => Math.round(v / 5) * 5;
