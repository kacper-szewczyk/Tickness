# Tickness

[English](README.md) | **Español** | [Polski](README.pl.md)

**Control de horas de código abierto para equipos pequeños, que funciona en tu propio proyecto de Firebase.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/en/timesheet-dark.png">
  <img src="docs/screenshots/en/timesheet-light.png" alt="La hoja de horas de Tickness con un temporizador en marcha y las entradas de una semana agrupadas por día">
</picture>

| Registrar el tiempo                                                                | Informes y exportación                                                                       | Gestionar el equipo                                                                                                      |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| ![Iniciar y detener un temporizador en un proyecto](docs/screenshots/en/timer.gif) | ![La página de informes con totales por proyecto y persona](docs/screenshots/en/reports.png) | ![La lista de miembros del espacio de trabajo con sus roles y una invitación pendiente](docs/screenshots/en/members.png) |
| ![La hoja de horas en un teléfono](docs/screenshots/en/mobile.png)                 | ![La primera página de un informe exportado a PDF](docs/screenshots/en/pdf-export.png)       |                                                                                                                          |

Las capturas de pantalla están en inglés por ahora. Todas muestran los datos de la demo y se generan con `npm run screenshots`.

**[Prueba la demo](https://ticknest-pi.vercel.app)**: inicia sesión con una de las cuentas de ejemplo que aparecen en la pantalla de inicio de sesión. Los datos de la demo se restablecen cada 24 horas. La interfaz está disponible en español.

¿Primera vez por aquí? La **[página del proyecto](https://ticknest-landing.vercel.app)** (en inglés) resume qué hace Tickness y en qué se diferencia de otras herramientas de control de horas.

La documentación completa está en inglés: consulta el [README](README.md) y la [guía de despliegue](docs/operations.md).

## Qué hace

- **Temporizador** siempre visible en la cabecera, con selección de proyecto y tarea. Los temporizadores en marcha se detienen solos a medianoche.
- **Hoja de horas** agrupada por día, con totales diarios y la opción de añadir entradas a mano.
- **Clientes, proyectos y tareas** en un catálogo con búsqueda y estimaciones en horas.
- **Informes** por día, cliente, proyecto, tarea o persona, con exportación a **CSV** y **PDF**.
- **Equipos**: invitaciones por enlace y los roles Propietario, Responsable y Miembro.
- **Presupuestos** (opcionales) para proyectos y personas.
- **Agentes de IA** (opcional): conecta Claude, ChatGPT, Claude Code o Cursor mediante el servidor MCP integrado para consultar tus horas, registrar tiempo y usar el temporizador con palabras normales. Consulta [Conecta un agente de IA](#conecta-un-agente-de-ia).
- **Importación desde Clockify**: trae tu historial desde el CSV de un informe detallado, con una vista previa antes de guardar.
- **Interfaz en inglés, español y polaco**, paletas de colores claras y oscuras, y un diseño que funciona en teléfonos.
- **Se instala como una app**: desde Chrome o Edge («Instalar la app» en el menú de la cuenta, al pie de la barra lateral, o en la barra de direcciones) o, en iPhone y iPad, con Compartir › Añadir a pantalla de inicio. Se abre en su propia ventana, carga sin conexión y pregunta antes de pasar a una versión nueva.

## Por qué Tickness

- **Los datos son tuyos.** Todo se guarda en tu proyecto de Firebase; los autores no gestionan ningún servidor y no ven tus entradas.
- **Sin cuotas por usuario.** Solo pagas el consumo de Firebase.
- **Sin vigilancia.** Ni capturas de pantalla, ni seguimiento de actividad, ni analítica en la aplicación.
- **Código abierto** con licencia MIT.

## ¿Cuánto cuesta?

Para un equipo de 5 a 25 personas que registran su tiempo cada día laborable, **normalmente 0 $ al mes**: el consumo medido cabe en las cuotas gratuitas de Firebase (5 personas usan alrededor del 6 % de las lecturas diarias de Firestore; 25 personas, alrededor del 37 %). Aun así, Cloud Functions exige el plan Blaze y una cuenta de facturación, así que [configura una alerta de presupuesto](docs/operations.md#set-a-budget-alert). La [estimación medida](docs/operations.md#what-does-it-cost) (en inglés) detalla los supuestos, los precios para europe-west1 y us-central1 y la fecha de la medición. Es una estimación, no una garantía.

## Conecta un agente de IA

Tickness incluye un servidor MCP opcional para trabajar con el tiempo desde una app de IA: «¿Cuántas horas facturables registré para Maple el mes pasado?», «Registra ayer de 9:00 a 11:30 en el proyecto Portal» o «Detén mi temporizador». El agente actúa en nombre de quien lo conectó, con su rol en cada espacio de trabajo, así que ve y cambia exactamente lo mismo que esa persona en la aplicación.

1. Actívalo en tu despliegue: define `ENABLE_MCP=true` y algunos parámetros, y despliega Functions y la aplicación web. Los pasos están en la [guía de despliegue](docs/operations.md#mcp-server-for-ai-agents-optional) (en inglés).
2. Cada persona copia la URL del servidor desde **Configuración → Apps conectadas** en Tickness.
3. La añade como conector personalizado en su app de IA (Claude.ai y Claude Desktop: Settings → Connectors; Claude Code: `claude mcp add --transport http tickness <URL del servidor>`; Cursor: `mcp.json`; ChatGPT: un conector en modo desarrollador), inicia sesión en Tickness y elige **Permitir**. Los pasos para cada app están en [Connect an AI app](docs/operations.md#connect-an-ai-app).

Las apps conectadas se pueden desconectar en cualquier momento en **Configuración → Apps conectadas**.

## Lo que (todavía) no hace

- No tiene integraciones con gestores de incidencias ni con otros calendarios (solo las sugerencias opcionales de Google Calendar, de solo lectura, y la facturación experimental con Fakturownia, más abajo), API REST pública (los agentes de IA pueden usar el [servidor MCP](#conecta-un-agente-de-ia) opcional), aplicación móvil ni extensión de navegador. La aplicación web funciona en navegadores móviles.
- No tiene facturación propia. Las tarifas por hora, los importes facturables, un resumen facturable en CSV por cliente y las facturas creadas en Fakturownia son experimentales, detrás de la [opción `VITE_FEATURE_INVOICING_ENABLED`](docs/operations.md#billable-rates-optional) (en inglés).

## Despliegue

El camino más corto: la aplicación web en Vercel y el backend (reglas de Firestore, índices y Functions) en Firebase. Los pasos están en la sección [Deploy](README.md#deploy) y los detalles, en la [guía de despliegue](docs/operations.md).

## Preguntas y ayuda

Puedes plantear preguntas, proponer ideas y enseñar tu propia instalación en [GitHub Discussions](https://github.com/kacper-szewczyk/Tickness/discussions) (también en español), y avisar de errores abriendo una [incidencia (issue)](https://github.com/kacper-szewczyk/Tickness/issues/new/choose). Las vulnerabilidades de seguridad se comunican en privado, como explica [SECURITY.md](SECURITY.md).

## Licencia

Tickness se distribuye bajo la [licencia MIT](LICENSE).
