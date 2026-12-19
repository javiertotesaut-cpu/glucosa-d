# Sintonía (antes Glucosa D)

App web (instalable en iPhone) para el día a día con diabetes tipo 1: registro por texto/voz y foto,
calculadora de NovoRapid con ratios propios, historial y lectura automática del FreeStyle Libre vía LibreLinkUp.

- `docs/`: la app (HTML estático, se sirve con GitHub Pages). `docs/config.js` lleva la URL y la clave publicable de Supabase.
- `supabase/migrations/`: tablas y seguridad (RLS). Solo los emails de la tabla `invitados` ven datos.
- `supabase/functions/libre-sync`: lee LibreLinkUp cada 5 min (pg_cron). Secretos: `LIBRE_EMAIL`, `LIBRE_PASSWORD`.
- `supabase/functions/asistente`: llama a Claude para interpretar texto/fotos y buscar patrones. Secreto: `ANTHROPIC_API_KEY`.

LibreLinkUp no tiene API oficial; se usa la misma vía que nightscout-librelink-up y puede dejar de funcionar si Abbott la cambia.
- `supabase/functions/atajo`: entrada desde Atajos de Apple. Recibe `{clave, texto}` (lo dictado: lo interpreta Claude, lo guarda y devuelve una frase para Siri), `{clave, entreno:{...}}` (entreno del Apple Watch) o `{clave, salud:{km, pasos}}` (resumen del día). Se despliega **sin verificación de JWT** (la autoriza la clave personal que se crea en Perfil → "Apuntar con Siri"; migración `004_atajo.sql`).
- Hidratos de las comidas: Claude reconoce el alimento y los gramos; los hidratos por 100 g salen de la tabla BEDCA (`docs/alimentos.js` y `supabase/functions/_shared/alimentos.ts`, generadas con `python3 herramientas/bedca.py`; fuente: BEDCA, AESAN, uso personal no comercial), de la etiqueta de un envasado (foto) o, si no hay, de la estimación de Claude. Si ella corrige los gramos, se guarda como su ración en `perfil.datos.raciones` y se usa la próxima vez. Bebidas con azúcar y raciones grandes piden confirmación.
- Código de barras (Hoy → "Código de barras"): lee EAN/UPC con la cámara (`BarcodeDetector` si existe; si no, ZXing en `docs/vendor/zxing.min.js`) y busca los hidratos por 100 g en Open Food Facts (base mundial y gratuita, se consulta desde el móvil). Antes mira sus productos guardados (`perfil.datos.raciones[...].ean`). Si no está o no tiene hidratos, ofrece la foto de la etiqueta y guarda el código con lo aprendido.
- Informe para la consulta (Historial): PDF de 14 días hecho en el propio móvil con jsPDF (`docs/vendor/jspdf.umd.min.js`): tiempo en rangos, curva media del día (percentiles), tratamiento, día a día y bajadas.
- Resumen de la semana: `supabase/functions/_shared/resumen.ts`, lo lanza `libre-sync` el domingo a partir de las 20:00 (Madrid), lo guarda en `resumenes` (migración `007_resumen_semanal.sql`) y lo manda como aviso. Desde Historial se puede pedir en el momento (`libre-sync` con `{resumen:true}`, sin aviso). Se apaga en Perfil → Avisos.
- `supabase/functions/_shared`: cuenta de la calculadora y hora de Madrid compartidas, y los avisos (`avisos.ts`), que `libre-sync` comprueba tras cada lectura.
- Avisos (web push): migración `005_avisos.sql`, secretos `VAPID_PUBLIC`, `VAPID_PRIVATE`, `VAPID_SUBJECT` en las funciones y la clave pública en `docs/config.js` (`vapid`). Se generan con `npx web-push generate-vapid-keys`. Alternativa usada: tabla `ajustes_privados` (migración 006, solo service_role) con `vapid_public`, `vapid_private` y `vapid_subject`. `docs/sw.js` muestra las notificaciones.

## Atajo de Siri "Apunta en Sintonía"

1. En la app: Perfil → Apuntar con Siri → Crear clave del atajo. Copia la dirección y la clave.
2. En el iPhone, app Atajos → `+` → nombre "Apunta en Sintonía".
3. Acción **Dictar texto** (idioma Español; dejar de escuchar: tras una pausa).
4. Acción **Obtener contenido de URL**: pega la dirección; Método `POST`; Cuerpo `JSON` con dos campos de texto: `clave` (pega la clave) y `texto` (elige la variable "Texto dictado").
5. Acción **Mostrar resultado** con el "Contenido de la URL". Con Siri, lo lee en voz alta.
6. Opcional: Ajustes → Botón de acción → Atajo, o Ajustes → Accesibilidad → Tocar → Tocar atrás → Doble toque → "Apunta en Sintonía".

## Entrenos del Apple Watch (automático, gratis)

App Atajos → Automatización → Nueva → **Entreno del Apple Watch** → "Al terminar" → Ejecutar inmediatamente. Acciones:
1. **Obtener contenido de URL**: misma dirección; `POST`; cuerpo `JSON`: `clave` (texto) y `entreno` (diccionario) con `tipo` (tipo de entreno), `min` (duración en minutos), `km` (distancia), `kcal` (energía activa) y `fc` (pulso medio) usando los datos del entreno.

Si el entreno se dispara dos veces, la función no lo duplica.

## Kilómetros y pasos del día (automático, gratis)

App Atajos → Automatización → Nueva → **Hora del día** 23:00, a diario, Ejecutar inmediatamente. Acciones:
1. **Buscar muestras de Salud**: Distancia andando + corriendo, de hoy → **Calcular estadísticas** (suma) → variable `km`.
2. **Buscar muestras de Salud**: Pasos, de hoy → suma → variable `pasos`.
3. **Obtener contenido de URL**: `POST`, JSON con `clave` y `salud` (diccionario con `km` y `pasos`).

Se guarda una nota "actividad del día" por día (si se repite, se reemplaza).

## Avisos en el iPhone

Con la app abierta desde el icono de la pantalla de inicio: Perfil → Avisos → **Activar avisos en este móvil**. Javier puede hacer lo mismo en su móvil y marcar "solo bajadas".
