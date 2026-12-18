# pi-0x36-custom

> 0x36 custom config — a [pi](https://pi.dev) package bundling extensions, prompt templates, and a theme.

## What's inside

| Path | Type | What it does |
|---|---|---|
| `extensions/exec-time.ts` | extension | **Tiempos de ejecución en la última línea del footer**: `⏱ resp 12.3s  tools 4.5s  total 16.8s` — acumulado por sesión y en vivo mientras corre. `resp` = espera del proveedor + streaming (turn_start → message_end del asistente), `tools` = suma de `durationMs` de las herramientas, `total` = runs del agente (agent_start → agent_end). Usa `ctx.ui.setStatus("exec-time", …)`; el footer de `tok-per-second` pinta los statuses de extensiones como última línea. |
| `extensions/lib/exec-time.ts` | lib | Helpers puros `formatDuration` y máquina de estados `ExecTimer` (`start/end` de run, turno y tool; `snapshot(now)` en vivo; `reset`), testables con timestamps inyectados. |
| `extensions/tok-per-second.ts` | extension | Replaces the footer with a live `tok/s` indicator: **live / max / avg** tokens per second under the model name, colored by a red → green → cyan gradient (`0` → `50` → `100+` tok/s). Replicates the native footer (pwd + git branch + session, usage stats, context %, model) and adds the tok/s line right-aligned below it. La línea pwd muestra `[±branch]` en tiempo real + **tamaño del directorio a la derecha del estado de git** `📦 1.23 GB` con **gradiente blanco→rojo 0–5 GB** (`0 GB #ffffff` → `5 GB #ff0000`, poll cada 15s via `du -sb`→`-sk`→fallback). La **IP pública** va en la línea de tok/s, a la izquierda y bajo la info de consumo, con la **bandera del país de la IP**: `🇨🇱 191.113.48.133` (poll cada 5 min via `ip-api.com`, que devuelve IP + país en un solo request). |
| `extensions/dir-size.ts` | extension | Tamaño del directorio donde se abrió pi en **GB/MB/KB** (auto escala 1024, gradiente **blanco→rojo 0–5 GB**). Provee comandos `/du [ruta] [--gb\|--mb\|--kb\|--bytes\|-h]` y aliases `/dir-size`, `/tamaño` (`ej: /du --gigas`, `/du ./dist --mb`) + tool `dir_size` para “¿cuánto pesa?”. El **render visual** está integrado en el footer de `tok-per-second` a la derecha del estado de git `📦 1.23 GB` (poll cada 15s `du -sb`→`-sk`→fallback). |
| `extensions/lib/dir-size.ts` | lib | Helpers puros `formatBytes`/`parseDuArgs`/`getDirSize`/`formatCwdShort`/`sizeGradientRgb` para `dir-size` (testable sin TUI, gradiente blanco→rojo). |
| `extensions/external-ip.ts` | extension | **IP pública del equipo**: comando `/ip` (consulta bajo demanda y notifica `🇨🇱 1.2.3.4 (CL)`). El valor vivo se pinta en el footer de `tok-per-second`, en la línea de tok/s a la izquierda (bajo la info de consumo), como `🇨🇱 1.2.3.4` — el emoji es la bandera del país de la IP (poll cada 5 min). |
| `extensions/lib/external-ip.ts` | lib | Helpers `parseIp`/`parseIpInfo`/`flagEmoji`/`fetchExternalIp` para `external-ip`: stdlib `fetch` + `isIP`, timeout 5s, un solo proveedor `ip-api.com` (IP + `countryCode`), `'CL'` → 🇨🇱, fetch inyectable para tests sin red. |
| `extensions/lib/git.ts` | lib | Helpers puros `parsePorcelain`/`branchSegment` y poller git para `tok-per-second`. |
| `extensions/exit-alias.ts` | extension | Adds a `/exit` command as an alias for quitting pi cleanly. |
| `extensions/changes.ts` | extension | **Cambios por líneas de la sesión**: comando `/diff` muestra u oculta en un widget **sobre el campo de texto** los archivos tocados por las tools `edit`/`write` durante la sesión con sus líneas añadidas/eliminadas (`+N` en verde, `-M` en rojo) respecto al contenido que tenían antes del primer toque, y el total. Edits/writes repetidos no pisan el baseline; archivos sin diff no aparecen. Mientras el widget está visible se refresca solo tras cada `edit`/`write` exitoso (no con errores). |
| `extensions/lib/changes.ts` | lib | Helpers puros `diffLineStats` (Myers sobre líneas, `null` = archivo inexistente, fallback para reescrituras gigantes) y `formatChangesReport` (con pintado opcional verde/rojo) para `/diff`. |
| `extensions/retry-no-stop-reason.ts` | extension | Si el modelo cierra el turno **sin una razón de término válida** (`stopReason` ausente, `null`, `""` o `"pending"`) o **trunca la respuesta** (`"length"`, el aviso “Response was truncated before completion.” de pi), omite la respuesta incompleta con `context_edit` y reintenta la misma consulta: el siguiente request reenvía el contexto anterior. Máximo **3 reintentos por corrida** (luego avisa y deja terminar). No actúa si hubo tool calls: esos ya fuerzan otro turno. |
| `extensions/svg-from-image.ts` | extension | **Imagen → SVG** con el modelo `markldn/Unlimited-SVG-GGUF:Q8_0` servido por llama.cpp (`http://localhost:1337/v1`): tool `svg_from_image` (para el LLM) y comando `/svg <imagen>` (PNG/JPEG/GIF/WebP detectados por magic bytes) que escribe `<imagen>.svg` al lado. Endpoint/modelo por `SVG_BASE_URL` / `SVG_MODEL`. |
| `extensions/lib/retry-no-stop-reason.ts` | lib | Helper puro `isMissingStopReason` (razones terminales completas de pi: `stop`, `toolUse`, `error`, `aborted`, `deferred`; `length` y las desconocidas cuentan como reintentables) y `MAX_RETRIES`. |
| `prompts/expoc.md` | prompt template | Builds an exploit / PoC for a given CVE: recon via web search, root-cause analysis from patch diffs, primitive mapping, and minimal trigger payload. |
| `prompts/threat.md` | prompt template | Threat-intel search for a CVE: targeted industries, attacked countries (ISO-3166), and exploit/PoC references with source URLs. |
| `test/exec-time.test.ts` | test | Self-check de `formatDuration`/`ExecTimer` y del wiring de eventos de `exec-time` con pi/ctx falsos (`node test/exec-time.test.ts`). |
| `test/tokps.test.ts` | test | Assert-based self-check for the tok/s math (`node test/tokps.test.ts`). |
| `test/branch-status.test.ts` | test | Assert-based self-check for the footer branch segment (`node test/branch-status.test.ts`). |
| `test/dir-size.test.ts` | test | Assert-based self-check para `formatBytes`/`parseDuArgs`/`getDirSize` (`node test/dir-size.test.ts`). |
| `test/external-ip.test.ts` | test | Self-check de `parseIp`/`parseIpInfo`/`flagEmoji`/`fetchExternalIp` con fetch falso (sin red real) (`node test/external-ip.test.ts`). |
| `test/retry-no-stop-reason.test.ts` | test | Self-check de `isMissingStopReason` y del wiring `turn_end`: reintento sin razón y con respuesta truncada, `context_edit`, límite de 3 y reset por `before_agent_start` (`node test/retry-no-stop-reason.test.ts`). |
| `test/changes.test.ts` | test | Self-check de `diffLineStats`/`formatChangesReport` y del wiring `/diff`: widget con colores, toggle y refresco en vivo, baseline por archivo, `edit`/`write`, alta/baja, sin diff y reset de sesión (`node test/changes.test.ts`). |
| `test/svg-from-image.test.ts` | test | Self-check de `sniffMime`/`extractSvg` y del wiring `/svg` + tool con fetch falso, sin red (`node test/svg-from-image.test.ts`). |
| `test/svg-from-image.e2e.ts` | test | E2E real contra el llama.cpp local: genera un PNG (círculo rojo), exige que la extensión escriba un `<svg>` con una forma roja y comprueba la tool (`node test/svg-from-image.e2e.ts`, requiere el modelo cargado). |

## Requirements

- [pi coding agent](https://github.com/earendil-works/pi) (Node.js ≥ 22 for running the test)
- Git (for the git install source)

## Install from GitHub

```bash
# global (user settings, ~/.pi/agent/settings.json)
pi install git:github.com/0x360x36/pi-0x36-custom

# or with SSH
pi install git:git@github.com:0x360x36/pi-0x36-custom

# project-local, so the team shares it (.pi/settings.json)
pi install -l git:github.com/0x360x36/pi-0x36-custom

# try it for this run only, without installing
pi -e git:github.com/0x360x36/pi-0x36-custom
```

Pinning a release ref (recommended for reproducibility):

```bash
pi install git:github.com/0x360x36/pi-0x36-custom@v1
```

Verify with `pi list`, then restart pi (or start a new session) for extensions to load.

## Usage

| What | How |
|---|---|
| tok/s footer | enabled automatically once the extension loads; you'll see `tok/s <live> max <peak> avg <session>` under the model name |
| tiempos | última línea del footer: `⏱ resp 12.3s  tools 4.5s  total 16.8s` (acumulado de sesión, en vivo mientras pi trabaja; se resetea con sesión nueva) |
| branch status | `[±main]` en el footer: `[` `]` blancos, `±` verde = clean/synced, `+` verde = staged, `●` amarillo = unstaged, `?` amarillo = untracked, `✖` rojo = conflicto, `↑`/`↓` rojo = ahead/behind (ej. `[±main ●2 ?1 ↑1]`, `?2` = 2 untracked) |
| tamaño directorio | en footer, **a la derecha del estado de git**: `~/proyecto [±main] 📦 1.23 GB` — gradiente **blanco→rojo 0–5 GB**, poll cada 15s |
| tamaño puntual | `/du [ruta] [--gb\|--mb\|--kb\|--bytes\|-h]` — alias `/dir-size`, `/tamaño` (ej: `/du --gigas`, `/du ./dist --mb`, `/du --unit=gb`) |
| tamaño (LLM) | tool `dir_size` — pregunta “¿cuánto pesa este proyecto?” |
| IP pública | `🇨🇱 1.2.3.4` en la línea de tok/s, a la izquierda y bajo la info de consumo; el emoji es la bandera del país de la IP (refresco cada 5 min) — `/ip` consulta al momento |
| quit | `/exit` |
| cambios de sesión | `/diff` — muestra/oculta widget sobre el editor con los archivos modificados por `edit`/`write` durante la sesión, diff neto por archivo (`+N` verde / `-M` rojo) y total; se actualiza en vivo mientras está visible |
| reintento sin razón | automático: si el turno acaba sin `stopReason` válido o la respuesta se trunca (`length`), se omite esa respuesta y se repite la consulta (máx. 3 veces por corrida) |
| imagen → SVG | `/svg <imagen>` escribe `<imagen>.svg` (PNG/JPEG/GIF/WebP; llama.cpp en `SVG_BASE_URL`, modelo `SVG_MODEL`) — el LLM lo hace con la tool `svg_from_image` |
| CVE exploit / PoC | `/expoc` then provide a CVE ID |
| CVE threat intel | `/threat` then provide a CVE ID |

## Development

```bash
node test/exec-time.test.ts    # self-check for exec-time (respuesta / tools / total)
node test/tokps.test.ts          # self-check for the tok/s calculations
node test/branch-status.test.ts  # self-check for the footer branch segment
node test/dir-size.test.ts       # self-check for dir-size (GB/MB/KB)
node test/external-ip.test.ts    # self-check for external-ip (fetch falso, sin red)
node test/retry-no-stop-reason.test.ts  # self-check for retry-no-stop-reason
node test/changes.test.ts        # self-check for changes (/diff por líneas)
node test/svg-from-image.test.ts # self-check for svg-from-image (fetch falso)
node test/svg-from-image.e2e.ts  # e2e real contra llama.cpp local (imagen → SVG)
```

## Layout

```
extensions/   pi extensions (.ts, auto-discovered)
prompts/      prompt templates (.md, auto-discovered)
themes/       themes (.json, auto-discovered)
test/         assert-based self-checks
```

Resources are auto-discovered from the conventional directories — no `pi` manifest in `package.json` required.

## Security

**Pi extensions run with full system access.** Review the source (`extensions/`) before installing — and audit what you install with `pi -e git:github.com/0x360x36/pi-0x36-custom` to try it without persisting anything.
