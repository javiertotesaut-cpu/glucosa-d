// Guarda los patrones en public.patrones y avisa con una notificación cuando aparece uno nuevo.
// Se revisa cada 3 horas desde libre-sync. Los avisos solo salen de 9:00 a 22:00 (hora de Madrid):
// si se encuentra uno de noche, el aviso espera a la mañana.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { enviarPush } from "./avisos.ts";
import { madrid, rowAEv, type Perfil } from "./comun.ts";
import { detectarPatrones, type Lectura } from "./patrones.ts";

const DIA = 864e5;
const CADA = 3 * 3600e3;

export async function revisarPatrones(admin: SupabaseClient, opc: { forzar?: boolean } = {}) {
  const ahora = Date.now();
  const { data: est } = await admin.from("avisos_estado").select("ultimo").eq("tipo", "patrones_revision").maybeSingle();
  const ultima = est?.ultimo ? new Date(est.ultimo).getTime() : 0;
  if (!opc.forzar && ahora - ultima < CADA) return await avisarPendientes(admin, ahora);
  await admin.from("avisos_estado").upsert({ tipo: "patrones_revision", ultimo: new Date(ahora).toISOString() });

  const { data: pf } = await admin.from("perfil").select("datos").eq("id", 1).maybeSingle();
  const prof: Perfil = { lo: 70, hi: 180, ...(pf?.datos ?? {}) };
  const desde = new Date(ahora - 28 * DIA).toISOString();
  const lec: Lectura[] = [];
  for (let p = 0; p < 50; p++) {
    const { data } = await admin.from("lecturas").select("t,v").gte("t", desde).order("t").range(p * 1000, p * 1000 + 999);
    lec.push(...(data ?? []).map((r) => ({ t: new Date(r.t).getTime(), v: r.v as number })));
    if (!data || data.length < 1000) break;
  }
  const { data: evs } = await admin.from("eventos").select("id,t,tipo,datos").gte("t", desde).order("t").limit(5000);
  const encontrados = detectarPatrones(lec, (evs ?? []).map(rowAEv), prof, ahora);

  const { data: previos } = await admin.from("patrones").select("clave,activo,desactivado,avisado");
  const prev = new Map((previos ?? []).map((p) => [p.clave as string, p]));
  const nuevos: string[] = [];
  const iso = new Date(ahora).toISOString();
  for (const p of encontrados) {
    const ya = prev.get(p.clave);
    const fila: Record<string, unknown> = {
      clave: p.clave, tipo: p.tipo, titulo: p.titulo, texto: p.texto, dias: p.dias, veces: p.veces, de: p.de,
      ultima: new Date(p.ultima).toISOString(), fuerza: p.fuerza, activo: true, actualizado: iso, desactivado: null,
    };
    // Nuevo de verdad: no existía, o se había ido hace más de una semana y ha vuelto
    const vuelve = ya && !ya.activo && (!ya.desactivado || ahora - new Date(ya.desactivado).getTime() > 7 * DIA);
    if (!ya || vuelve) {
      fila.primera = iso;
      // Si ella lo está mirando en la app (revisión a mano) no hace falta avisar
      fila.avisado = opc.forzar ? iso : null;
      nuevos.push(p.clave);
    }
    await admin.from("patrones").upsert(fila);
  }
  const siguen = new Set(encontrados.map((p) => p.clave));
  const idos = [...prev.values()].filter((p) => p.activo && !siguen.has(p.clave)).map((p) => p.clave);
  if (idos.length) await admin.from("patrones").update({ activo: false, desactivado: iso }).in("clave", idos);

  const enviados = opc.forzar ? 0 : (await avisarPendientes(admin, ahora)).enviados;
  return { revisado: true, patrones: encontrados.length, nuevos, enviados };
}

/** Manda (una sola vez) el aviso de los patrones nuevos que aún no se han avisado */
async function avisarPendientes(admin: SupabaseClient, ahora: number) {
  const h = madrid(ahora).h;
  if (h < 9 || h >= 22) return { enviados: 0 };
  const { data: pend } = await admin.from("patrones").select("clave,titulo,texto").eq("activo", true).eq("oculto", false).is("avisado", null).order("fuerza", { ascending: false });
  if (!pend?.length) return { enviados: 0 };
  const { data: pf } = await admin.from("perfil").select("datos").eq("id", 1).maybeSingle();
  const av = (pf?.datos as Perfil | undefined)?.avisos ?? {};
  // Se marcan como avisados aunque los avisos de patrones estén apagados, para no mandarlos todos de golpe al encenderlos
  await admin.from("patrones").update({ avisado: new Date(ahora).toISOString() }).in("clave", pend.map((p) => p.clave));
  if (av.activo === false || av.patrones === false) return { enviados: 0 };
  const titulo = pend.length === 1 ? `Patrón nuevo: ${pend[0].titulo}` : `${pend.length} patrones nuevos`;
  const texto = pend.length === 1 ? String(pend[0].texto) : pend.map((p) => p.titulo).join(" · ");
  const enviados = await enviarPush(admin, { titulo, texto: texto.length > 178 ? texto.slice(0, 177) + "…" : texto, tag: "patron", url: "./#patrones" });
  return { enviados };
}

/** Patrones activos en texto, para el resumen del domingo */
export async function patronesActivos(admin: SupabaseClient) {
  const { data } = await admin.from("patrones").select("clave,titulo,texto,primera,oculto").eq("activo", true).order("fuerza", { ascending: false });
  return data ?? [];
}
