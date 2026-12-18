# Glucosa D

App web (instalable en iPhone) para el día a día con diabetes tipo 1: registro por texto/voz y foto,
calculadora de NovoRapid con ratios propios, historial y lectura automática del FreeStyle Libre vía LibreLinkUp.

- `docs/`: la app (HTML estático, se sirve con GitHub Pages). `docs/config.js` lleva la URL y la clave publicable de Supabase.
- `supabase/migrations/`: tablas y seguridad (RLS). Solo los emails de la tabla `invitados` ven datos.
- `supabase/functions/libre-sync`: lee LibreLinkUp cada 5 min (pg_cron). Secretos: `LIBRE_EMAIL`, `LIBRE_PASSWORD`.
- `supabase/functions/asistente`: llama a Claude para interpretar texto/fotos y buscar patrones. Secreto: `ANTHROPIC_API_KEY`.

LibreLinkUp no tiene API oficial; se usa la misma vía que nightscout-librelink-up y puede dejar de funcionar si Abbott la cambia.
