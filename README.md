# Advenion · Comunicaciones industriales

Dashboard local de monitorización industrial con lecturas simuladas en el navegador. No utiliza backend ni envía datos a un servidor. La configuración de equipos se guarda en `localStorage`.

## Inicio

```bash
npm install
npm run dev
```

Para generar la versión estática:

```bash
npm run build
```

El workflow de GitHub Actions valida cada pull request contra `main` y publica automáticamente la carpeta `dist` en GitHub Pages al actualizar esa rama. En la primera publicación, comprueba en **Settings → Pages** que la fuente esté configurada como **GitHub Actions**.

## Uso

- Cambia entre las dos subredes desde las pestañas o la navegación lateral.
- Añade, edita y elimina equipos; IPs duplicadas o IPv4 no válidas se rechazan.
- Selecciona una tarjeta para consultar su gráfica de latencia.
- Pausa la simulación o acelérala a ×5 / ×10.
- Usa **Forzar fallo** para generar un timeout de demostración y **Analizar fallos con IA** para obtener un diagnóstico heurístico local.

La latencia se simula normalmente entre 2 y 15 ms. Los fallos aleatorios son excepcionales (probabilidad del 0,001 % por equipo y ciclo) y pueden representar un pico o un timeout breve. Para mostrar una incidencia durante una demostración, usa **Forzar fallo**. Los históricos de pings, eventos y lecturas viven en memoria y se reinician al recargar; la lista y configuración de equipos sí persisten.
