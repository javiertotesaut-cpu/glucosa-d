#!/usr/bin/env python3
"""Genera la tabla de alimentos de Glucosa D a partir de BEDCA (Base de Datos Española de Composición de Alimentos, AESAN).

Uso: python3 herramientas/bedca.py
Necesita acceso a www.bedca.net. Crea:
  - herramientas/bedca-completa.json         (todo lo descargado, para revisar)
  - docs/alimentos.js                         (la tabla que usa la app)
  - supabase/functions/_shared/alimentos.ts   (la misma tabla para el atajo de Siri)

Solo se guardan los alimentos con hidratos (>= 1 g por 100 g): los que no tienen
(carne, pescado, aceite...) no cambian la dosis y alargarían la lista que se manda a Claude.
Uso personal y no comercial, citando la fuente, según las condiciones de BEDCA.
"""
import json, sys, time, urllib.request, xml.etree.ElementTree as ET
from pathlib import Path

# La web de BEDCA a veces solo atiende por http; se prueba https y luego http.
URLS = ["https://www.bedca.net/bdpub/procquery.php", "http://www.bedca.net/bdpub/procquery.php"]
RAIZ = Path(__file__).resolve().parent.parent
HEAD = {"Content-Type": "text/xml", "User-Agent": "glucosa-d", "Origin": "https://www.bedca.net",
        "Referer": "https://www.bedca.net/bdpub/index.php"}
ATTRS_DET = ["f_id", "f_ori_name", "f_eng_name", "c_id", "c_eng_name", "best_location", "v_unit", "value_type", "edible_portion"]


def q(xml: str) -> ET.Element:
    # https primero; http solo si https no conecta (hoy http redirige a https con 308).
    for intento in range(8):
        url = URLS[0] if intento < 6 else URLS[-1]
        try:
            req = urllib.request.Request(url, data=xml.encode(), headers=HEAD)
            with urllib.request.urlopen(req, timeout=90) as r:
                return ET.fromstring(r.read())
        except Exception as e:  # noqa: BLE001
            print(f"  reintento {intento + 1} ({e})", file=sys.stderr)
            if intento == 7:
                raise
            time.sleep(5 * (intento + 1))


def consulta(nivel, attrs, conds, orden="f_ori_name"):
    s = f'<?xml version="1.0" encoding="utf-8"?><foodquery><type level="{nivel}"/><selection>'
    s += "".join(f'<atribute name="{a}"/>' for a in attrs) + "</selection>"
    for a, rel, v in conds:
        s += f'<condition><cond1><atribute1 name="{a}"/></cond1><relation type="{rel}"/><cond3>{v}</cond3></condition>'
    s += f'<order ordtype="ASC"><atribute3 name="{orden}"/></order></foodquery>'
    return q(s)


def valor(fv):
    if (fv.findtext("value_type") or "") == "TR":
        return 0.0
    try:
        return float(fv.findtext("best_location") or "")
    except ValueError:
        return None


def main():
    todos = consulta(1, ["f_id", "f_ori_name", "f_eng_name", "f_origen"], [("f_origen", "EQUAL", "BEDCA")])
    lista = [(f.findtext("f_id"), f.findtext("f_ori_name")) for f in todos.findall("food")]
    print(f"{len(lista)} alimentos en BEDCA", file=sys.stderr)
    # Lo ya descargado se guarda en herramientas/.bedca-parcial.json para poder continuar si se corta.
    parcial = RAIZ / "herramientas/.bedca-parcial.json"
    hechos = {a["id"]: a for a in json.loads(parcial.read_text())} if parcial.exists() else {}
    salida = []
    for i, (fid, nombre) in enumerate(lista, 1):
        if int(fid) in hechos:
            salida.append(hechos[int(fid)])
            continue
        d = consulta(2, ATTRS_DET, [("publico", "EQUAL", "1"), ("f_id", "EQUAL", fid)], orden="componentgroup_id")
        food = d.find("food")
        if food is None:
            continue
        hc = fibra = None
        for fv in food.findall("foodvalue"):
            c = fv.findtext("c_eng_name")
            if c == "carbohydrate":
                hc = valor(fv)
            elif c == "fibre, total dietary":
                fibra = valor(fv)
        salida.append({"id": int(fid), "n": (nombre or "").strip(), "hc": hc, "fibra": fibra})
        if i % 50 == 0:
            print(f"  {i}/{len(lista)}", file=sys.stderr)
            parcial.write_text(json.dumps(salida, ensure_ascii=False))
        time.sleep(0.2)

    (RAIZ / "herramientas/bedca-completa.json").write_text(json.dumps(salida, ensure_ascii=False, indent=1))
    # Valores de BEDCA claramente erróneos (cocinados con los hidratos del crudo, etc.): se quitan.
    errores = {2661, 2199, 2200, 2490}  # arroz hervido 85, judías blancas cocidas 55, lenteja hervida 55, leche de almendra 60
    con_hc = [[a["id"], a["n"], round(a["hc"], 1)] for a in salida if a["hc"] is not None and a["hc"] >= 1 and a["id"] not in errores]
    con_hc.sort(key=lambda a: a[1].lower())
    fecha = time.strftime("%Y-%m-%d")
    cab = (f"// Tabla de alimentos con hidratos de carbono por 100 g de porción comestible.\n"
           f"// Fuente: BEDCA, Base de Datos Española de Composición de Alimentos (AESAN), www.bedca.net. Descargada el {fecha}.\n"
           f"// Generado con herramientas/bedca.py: no editar a mano. Formato: [id BEDCA, nombre, g de HC por 100 g].\n")
    datos = json.dumps(con_hc, ensure_ascii=False, separators=(",", ":")).replace("],[", "],\n[")
    (RAIZ / "docs/alimentos.js").write_text(cab + f"window.BEDCA={datos};\n")
    (RAIZ / "supabase/functions/_shared/alimentos.ts").write_text(cab + f"export const BEDCA: [number, string, number][] = {datos};\n")
    parcial.unlink(missing_ok=True)
    print(f"{len(con_hc)} alimentos con hidratos guardados", file=sys.stderr)


if __name__ == "__main__":
    main()
