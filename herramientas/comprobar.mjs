// Comprobaciones antes de publicar Sintonía (las lanza GitHub en cada cambio: .github/workflows/comprobar.yml).
// Uso: node herramientas/comprobar.mjs
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../docs/index.html", import.meta.url), "utf8");
const fallos = [];

// 1. Registro rápido sin Glucosa: la glucosa llega sola del sensor (lo pidieron Javier y Valentina el 19 dic).
const bloque = (ini, fin) => { const i = html.indexOf(ini); return i < 0 ? "" : html.slice(i, html.indexOf(fin, i) + fin.length); };
const botones = bloque('<div class="qtipos"', "</div>");
const selector = bloque('<select id="qTipo"', "</select>");
const qu = (html.match(/const QU=\{[^}]*\}/) || [""])[0];
if (!botones) fallos.push("No encuentro los botones del Registro rápido.");
if (/data-q="glucosa"/.test(botones) || />\s*Glucosa\s*</i.test(botones)) fallos.push("Ha vuelto el botón de Glucosa al Registro rápido.");
if (/value="glucosa"/.test(selector)) fallos.push("Ha vuelto la opción de Glucosa al selector del Registro rápido.");
if (/glucosa\s*:/.test(qu)) fallos.push("Ha vuelto Glucosa a las unidades del Registro rápido.");
if (!/data-q="rapida"/.test(botones.slice(0, botones.indexOf("</button>") + 9))) fallos.push("NovoRapid tiene que ser la primera opción del Registro rápido.");

// 1b. Hoy más limpia (lo pidió Javier el 26 dic): sin "Toca o desliza" y con el estado a la derecha del valor.
if (/>\s*Toca o desliza\s*</i.test(html)) fallos.push('Ha vuelto el texto "Toca o desliza" a la gráfica de Hoy.');
if (!/id="nowSt"/.test(bloque('<div class="nrow"', 'id="nowAgo"'))) fallos.push("El estado (en rango, alta, baja) tiene que ir a la derecha del valor de glucosa.");

// 1c. Los días del Historial usan la misma gráfica grande que Hoy, no una miniatura (lo pidió Javier el 26 dic).
if (/dspark|daySpark/.test(html) || !/class="gpanel" data-g=/.test(html)) fallos.push("Los días del Historial tienen que usar la misma gráfica que Hoy.");

// 1d. Sin pestaña Dosis: la calculadora se abre con "Calcular dosis" en el panel del botón + (lo pidió Javier el 26 dic).
if (/data-t="dosis"/.test(bloque('<nav class="tabs"', "</nav>"))) fallos.push("Ha vuelto la pestaña Dosis a la barra de abajo.");
if (!/id="abreDosis"/.test(html) || !/<section data-v="dosis">/.test(html)) fallos.push('Falta el botón "Calcular dosis" o la calculadora que abre.');

// 1f. Sin tarjeta "Registro rápido" en Hoy: se apunta con el botón + de arriba, que abre un panel (lo pidió Javier el 30 dic).
if (/class="qtipos"|Registro rápido/.test(bloque('<section data-v="hoy">', "</section>"))) fallos.push('Ha vuelto la tarjeta "Registro rápido" a Hoy: ahora va en el panel del botón +.');
const panel = bloque('<dialog id="mas"', "</dialog>");
if (!/id="masBtn"/.test(html)) fallos.push("Falta el botón + de arriba en Hoy.");
for (const q of ['data-q="rapida"', 'data-q="basal"', 'data-q="comida"', 'data-q="hipo"', 'id="abreDosis"']) if (!panel.includes(q)) fallos.push(`Falta una opción en el panel del botón + (${q}).`);

// 1e. Listas cortas (lo pidió Javier el 27 dic): patrones, días y raciones enseñan unos pocos y el resto se despliega.
for (const id of ["patMas", "dSem", "dMas", "racMas"]) if (!html.includes(`id="${id}"`)) fallos.push(`Falta el botón para desplegar una lista (${id}): las listas largas tienen que salir recogidas.`);

// 1f. Raciones aprendidas: nombre arriba y cantidad debajo, para que los nombres largos no se salgan (lo pidió Javier el 30 dic).
if (!/class="racs" id="racUl"/.test(html)) fallos.push("Las raciones aprendidas tienen que usar la lista .racs (los nombres largos se salían de la tarjeta).");

// 1g. "¿Qué ha pasado?" sin textos largos: el campo lleva una sola línea y no hay explicación debajo (lo pidió Javier el 31 dic).
const guia = (html.match(/<textarea id="say" placeholder="([^"]*)"/) || [])[1];
if (guia === undefined || guia.length > 35) fallos.push('El campo de "¿Qué ha pasado?" tiene que llevar una sola línea corta.');
if (!/id="sayHint"><\/p>/.test(html)) fallos.push('Ha vuelto la explicación debajo del campo de "¿Qué ha pasado?".');

// 1h. App compacta (lo pidió Javier el 31 dic: "todo es muy grande"), pero los campos no bajan de 16px: con menos, el iPhone hace zoom al tocarlos.
if (!/textarea,input,select\{font:inherit;font-size:16px/.test(html)) fallos.push("Los campos de escribir tienen que ir a 16px: con menos el iPhone hace zoom y con más se ven demasiado grandes.");

// 2. El código de la página tiene que poder leerse (un error aquí deja la app en blanco).
for (const [, js] of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
  try { new Function(js); } catch (e) { fallos.push("Error en el código de la página: " + e.message); }
}

if (fallos.length) { console.error("✗ " + fallos.join("\n✗ ")); process.exit(1); }
console.log("✓ Todo en orden: botón + sin Glucosa, NovoRapid primero, Hoy limpia y el código de la página se lee bien.");
