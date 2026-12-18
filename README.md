# Glucosa D

App web (instalable en iPhone) para el día a día con diabetes tipo 1: registro por texto/voz y foto,
calculadora de NovoRapid con ratios propios, historial y lectura automática del FreeStyle Libre vía LibreLinkUp.

- `docs/`: la app (HTML estático, se sirve con GitHub Pages). `docs/config.js` lleva la URL y la clave publicable de Supabase.
- `supabase/migrations/`: tablas y seguridad (RLS). Solo los emails de la tabla `invitados` ven datos.
- `supabase/functions/libre-sync`: lee LibreLinkUp cada 5 min (pg_cron). Secretos: `LIBRE_EMAIL`, `LIBRE_PASSWORD`.
- `supabase/functions/asistente`: llama a Claude para interpretar texto/fotos y buscar patrones. Secreto: `ANTHROPIC_API_KEY`.

LibreLinkUp no tiene API oficial; se usa la misma vía que nightscout-librelink-up y puede dejar de funcionar si Abbott la cambia.
- `supabase/functions/atajo`: entrada por voz desde un Atajo de Siri. Recibe `{clave, texto}`, lo interpreta con Claude, lo guarda y devuelve una frase para que Siri la lea. Se despliega **sin verificación de JWT** (la autoriza la clave personal que se crea en Perfil → "Apuntar con Siri"; migración `004_atajo.sql`).

## Atajo de Siri "Apunta en Glucosa"

1. En la app: Perfil → Apuntar con Siri → Crear clave del atajo. Copia la dirección y la clave.
2. En el iPhone, app Atajos → `+` → nombre "Apunta en Glucosa".
3. Acción **Dictar texto** (idioma Español; dejar de escuchar: tras una pausa).
4. Acción **Obtener contenido de URL**: pega la dirección; Método `POST`; Cuerpo `JSON` con dos campos de texto: `clave` (pega la clave) y `texto` (elige la variable "Texto dictado").
5. Acción **Mostrar resultado** con el "Contenido de la URL". Con Siri, lo lee en voz alta.
6. Opcional: Ajustes → Botón de acción → Atajo, o Ajustes → Accesibilidad → Tocar → Tocar atrás → Doble toque → "Apunta en Glucosa".
