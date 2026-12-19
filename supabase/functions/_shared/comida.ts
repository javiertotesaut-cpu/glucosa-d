// Hidratos por alimento, igual que la app (docs/index.html, "alimentos: BEDCA + sus raciones + etiquetas").
// Claude dice qué es y cuántos gramos; los hidratos por 100 g salen de su etiqueta guardada, de BEDCA o, si no hay, de la estimación de Claude.
import { BEDCA } from "./alimentos.ts";
import { fmt, num, type Perfil } from "./comun.ts";

const BEDCA_ID = new Map(BEDCA.map((a) => [a[0], a]));

export const clave = (s: unknown) => String(s ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  .replace(/[^a-z0-9ñ ]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);

export const COMIDA_FMT = '{"tipo":"comida","desc":texto breve,"items":[{"n":alimento y ración en palabras,"clave":nombre corto del alimento en minúsculas,"g":gramos o ml que ha comido,"bedca":id de la tabla|null,"hc100":tu estimación de g de HC por 100 g,"dicho":true si ella dijo la cantidad,"bebida":true si es bebida con azúcar}],"conf":"alta|media|baja","sup":supuestos en una frase}';

export const COMIDA_REGLAS = "En comidas tu trabajo es reconocer cada alimento, cómo está cocinado y cuántos gramos (o ml) se ha comido; los hidratos los pone la app con la tabla. Separa los alimentos (pan aparte del plato). Usa raciones españolas habituales. Si da la cantidad (g, ml, unidades, \"media ración\"), conviértela a gramos y pon \"dicho\":true.";

type Racion = { n?: string; g?: number; hc100?: number; t?: number };

export function alimentosPrompt(prof: Perfil) {
  const r = (prof.raciones ?? {}) as Record<string, Racion>;
  const tu = Object.entries(r).map(([k, x]) =>
    k + " = " + [x.g ? `${fmt(x.g, 0)} g` : "", x.hc100 != null ? `etiqueta ${fmt(x.hc100)} g HC/100 g` : ""].filter(Boolean).join(", ")).join("; ");
  return `Sus raciones y productos aprendidos (si coincide, usa exactamente esa "clave"; si ella no dice cantidad, pon "dicho":false): ${tu || "ninguno"}` +
    (BEDCA.length ? `\nTabla BEDCA (id|alimento). Si el alimento está, pon su id en "bedca" (el más parecido en cómo se ha cocinado):\n${BEDCA.map((a) => a[0] + "|" + a[1]).join("\n")}` : "");
}

// Algunos datos de BEDCA están mal (p. ej. arroz hervido con los hidratos del arroz crudo):
// si la tabla y la estimación difieren mucho, no se usa la tabla.
const bedcaRara = (tabla: number, ia: number | null) => ia != null && Math.abs(tabla - ia) > Math.max(15, ia * 0.6);

// deno-lint-ignore no-explicit-any
export function resolverItem(it: Record<string, any>, prof: Perfil) {
  const k = clave(it.clave || it.n), tu = ((prof.raciones ?? {}) as Record<string, Racion>)[k];
  let g = num(it.g), hc100 = num(it.hc100), f = "IA", esTu = false;
  const b = BEDCA_ID.get(num(it.bedca) ?? -1);
  if (tu && tu.hc100 != null) { hc100 = tu.hc100; f = "etiqueta"; }
  else if (b && !bedcaRara(b[2], hc100)) { hc100 = b[2]; f = "BEDCA"; }
  if (tu && tu.g && it.dicho !== true) { g = tu.g; esTu = true; }
  // deno-lint-ignore no-explicit-any
  const o: Record<string, any> = { n: String(it.n ?? ""), clave: k, f };
  if (g != null && hc100 != null) { o.g = Math.round(g); o.hc100 = hc100; o.hc = g * hc100 / 100; } else { o.hc = num(it.hc) ?? 0; o.f = "IA"; }
  if (b && f === "IA") o.dudosa = true; // la tabla y la estimación no cuadran: se usa la estimación y se pide revisar
  if (b) { o.bedca = b[0]; o.bn = b[1]; }
  if (esTu) o.tu = true;
  if (it.bebida === true) o.bebida = true;
  if (!esTu && (o.dudosa || (it.dicho !== true && ((o.bebida && o.hc >= 10) || o.hc >= 60)))) o.rev = true;
  return o;
}
