# pi-0x36-custom

> 0x36 custom config — a [pi](https://pi.dev) package bundling extensions, prompt templates, and a theme.

## What's inside

| Path | Type | What it does |
|---|---|---|
| `extensions/exec-time.ts` | extension | **Tiempos de ejecución en la última línea del footer**: `⏱ ttft 0.8s  ttft (avg) 0.6s  answ 12.3s  tools 4.5s  total 16.8s` — acumulado por sesión y en vivo mientras corre. `ttft` = time-to-first-token del último turno (turn_start → primer delta del asistente; en vivo mientras espera), `ttft (avg)` = promedio de ttft de la sesión, `answ` = espera del proveedor + streaming (turn_start → message_end del asistente), `tools` = suma de `durationMs` de las herramientas, `total` = runs del agente (agent_start → agent_end). Usa `ctx.ui.setStatus("exec-time", …)`; el footer de `tok-per-second` pinta los statuses de extensiones como última línea. |
| `extensions/lib/exec-time.ts` | lib | Helpers puros `formatDuration` y máquina de estados `ExecTimer` (`start/end` de run, turno y tool; `snapshot(now)` en vivo; `reset`), testables con timestamps inyectados. |
| `extensions/tok-per-second.ts` | extension | Replaces the footer with a live `tok/s` indicator: **live / max / avg** tokens per second under the model name, colored by a red → green → cyan gradient (`0` → `50` → `100+` tok/s). Replicates the native footer (pwd + git branch + session, usage stats, context %, model) and adds the tok/s line right-aligned below it. La línea pwd muestra `[±branch]` en tiempo real + **tamaño del directorio a la derecha del estado de git** `📦 1.23 GB` con **gradiente blanco→rojo 0–5 GB** (`0 GB #ffffff` → `5 GB #ff0000`, poll cada 15s via `du -sb`→`-sk`→fallback). La **cadena de IPs** (`local → gateway → pública`, con bandera del país en la pública) va en la línea de tok/s, a la izquierda y bajo la info de consumo: `192.168.1.42 → 192.168.1.1 → 🇨🇱 191.113.48.133` (poll cada 5 min; la pública vía `ipwho.is` (HTTPS), que devuelve IP + país en un solo request). |
| `extensions/usage.ts` | extension | **Barra de uso del proveedor** en el footer: si el proveedor activo es `openkodo`, lee `baseUrl`/`apiKey` de `~/.pi/agent/models.json` (o `PI_CODING_AGENT_DIR`) y consulta `GET <base>/api/plugin/usage`; si es `commandcode`, consulta `GET /v1/billing/credits` + `GET /v1/usage/summary` en `api.commandcode.ai`. Poll cada 45s con Bearer token y pinta plan + barras `5h`, `7d` y `plan` (mensual) con color verde→amarillo→rojo vía `ctx.ui.setStatus("usage", …)`; los porcentajes usan hasta 2 decimales y muestran a su derecha el aumento `+%` desde el baseline de la sesión (en color accent; se re-ancla cuando una ventana se resetea). Con otros proveedores limpia el status y no consulta. |
| `extensions/lib/usage.ts` | lib | Helpers puros para `usage`: `parseUsage`, `usageEndpoint` (deriva `/api/plugin/usage` del `baseUrl` configurado y normaliza `api.openkodo.dev`→`.ai`), `commandCodeEndpoints`/`parseCommandCodeCredits`/`parseCommandCodeSummary`/`buildCommandCodeUsage`, `parseProviderConfig` + `parseOpenKodoConfig`/`parseCommandCodeConfig`/`load*Config` (literal, `$VAR`/`${VAR}`, `PI_CODING_AGENT_DIR`), `fetchOpenKodoUsage`/`fetchCommandCodeUsage` (fetch inyectable), `usageBar`, `usagePctColor`, `formatUsagePct`, `updateUsageBaseline` (re-ancla el baseline al resetear una ventana) y `formatUsageStatus` (con baseline opcional para el delta de sesión). |
| `extensions/dir-size.ts` | extension | Tamaño del directorio donde se abrió pi en **GB/MB/KB** (auto escala 1024, gradiente **blanco→rojo 0–5 GB**). Provee comandos `/du [ruta] [--gb\|--mb\|--kb\|--bytes\|-h]` y aliases `/dir-size`, `/tamaño` (`ej: /du --gigas`, `/du ./dist --mb`) + tool `dir_size` para “¿cuánto pesa?”. El **render visual** está integrado en el footer de `tok-per-second` a la derecha del estado de git `📦 1.23 GB` (poll cada 15s `du -sb`→`-sk`→fallback). |
| `extensions/lib/dir-size.ts` | lib | Helpers puros `formatBytes`/`parseDuArgs`/`getDirSize`/`sizeGradientRgb`/`sizeGradientFg` para `dir-size` (testable sin TUI, gradiente blanco→rojo). |
| `extensions/network-ip.ts` | extension | **IPs del equipo**: comando `/ip` (consulta bajo demanda y notifica `local → gateway → pública`, p. ej. `192.168.1.42 → 192.168.1.1 → 🇨🇱 1.2.3.4`). El valor vivo se pinta en el footer de `tok-per-second`, en la línea de tok/s a la izquierda (bajo la info de consumo), con la misma cadena; la bandera es el país de la IP pública (poll cada 5 min). |
| `extensions/lib/network-ip.ts` | lib | Helpers `parseIp`/`parseIpInfo`/`flagEmoji`/`fetchExternalIp`/`getLocalIp`/`getGatewayIp`/`formatNetworkChain` para `network-ip`: stdlib `fetch` + `isIP` + `os.networkInterfaces`, gateway por `route` (macOS) / `ip route` (Linux) / `route print` (Windows), timeout 5s, un solo proveedor `ipwho.is` (HTTPS, IP + `country_code`), `'CL'` → 🇨🇱, fetch inyectable para tests sin red. |
| `extensions/lib/git.ts` | lib | Helpers puros `parsePorcelain`/`branchSegment` y poller git para `tok-per-second`. |
| `extensions/exit-alias.ts` | extension | Adds a `/exit` command as an alias for quitting pi cleanly. |
| `extensions/diff.ts` | extension | **Cambios por líneas de todo el repo**: comando `/diff` muestra u oculta en un widget **sobre el campo de texto** los archivos modificados en el repositorio respecto a `HEAD` (staged + unstaged + untracked, sin ignorados) con sus líneas añadidas/eliminadas (`+N` en verde, `-M` en rojo) y el total. Mientras el widget está visible se refresca tras cada tool exitosa (no con errores). |
| `extensions/lib/diff.ts` | lib | Helpers `diffLineStats` (Myers sobre líneas, `null` = archivo inexistente, fallback para reescrituras gigantes), `parseNumstatZ`, `collectRepoChanges` (git vs `HEAD` + untracked) y `formatChangesReport` (con pintado opcional verde/rojo) para `/diff`. |
| `prompts/expoc.md` | prompt template | Builds an exploit / PoC for a given CVE: recon via web search, root-cause analysis from patch diffs, primitive mapping, and minimal trigger payload. |
| `prompts/threat.md` | prompt template | Threat-intel search for a CVE: targeted industries, attacked countries (ISO-3166), and exploit/PoC references with source URLs. |
| `test/exec-time.test.ts` | test | Self-check de `formatDuration`/`ExecTimer` y del wiring de eventos de `exec-time` con pi/ctx falsos (`node test/exec-time.test.ts`). |
| `test/tokps.test.ts` | test | Assert-based self-check for the tok/s math (`node test/tokps.test.ts`). |
| `test/branch-status.test.ts` | test | Assert-based self-check for the footer branch segment (`node test/branch-status.test.ts`). |
| `test/dir-size.test.ts` | test | Assert-based self-check para `formatBytes`/`parseDuArgs`/`getDirSize` (`node test/dir-size.test.ts`). |
| `test/network-ip.test.ts` | test | Self-check de `parseIp`/`parseIpInfo`/`flagEmoji`/`fetchExternalIp` (fetch falso, sin red real), `getLocalIp`, parsers de gateway y `formatNetworkChain` (`node test/network-ip.test.ts`). |
| `test/diff.test.ts` | test | Self-check de `diffLineStats`/`parseNumstatZ`/`collectRepoChanges`/`formatChangesReport` y del wiring `/diff`: widget con colores, toggle y refresco en vivo, repo git real con staged/unstaged/untracked/bajas, sin repo y sesión (`node test/diff.test.ts`). |
| `test/usage.test.ts` | test | Self-check de `parseUsage`/`usageEndpoint`/`parseOpenKodoConfig`/`fetchOpenKodoUsage`, helpers de Command Code (`commandCodeEndpoints`/`parseCommandCodeCredits`/`parseCommandCodeSummary`/`buildCommandCodeUsage`/`fetchCommandCodeUsage`), `usageBar`/`formatUsagePct`/`updateUsageBaseline`/`formatUsageStatus` y del wiring de `usage` con pi/ctx/fetch falsos y `models.json` temporal (`node test/usage.test.ts`). |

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
| tiempos | última línea del footer: `⏱ ttft 0.8s  ttft (avg) 0.6s  answ 12.3s  tools 4.5s  total 16.8s` (`ttft` del último turno, `ttft (avg)` promedio de la sesión; el resto acumulado de sesión, en vivo mientras pi trabaja; se resetea con sesión nueva) |
| branch status | `[±main]` en el footer: `[` `]` blancos, `±` verde = clean/synced, `+` verde = staged, `●` amarillo = unstaged, `?` amarillo = untracked, `✖` rojo = conflicto, `↑`/`↓` rojo = ahead/behind (ej. `[±main ●2 ?1 ↑1]`, `?2` = 2 untracked) |
| tamaño directorio | en footer, **a la derecha del estado de git**: `~/proyecto [±main] 📦 1.23 GB` — gradiente **blanco→rojo 0–5 GB**, poll cada 15s |
| tamaño puntual | `/du [ruta] [--gb\|--mb\|--kb\|--bytes\|-h]` — alias `/dir-size`, `/tamaño` (ej: `/du --gigas`, `/du ./dist --mb`, `/du --unit=gb`) |
| tamaño (LLM) | tool `dir_size` — pregunta “¿cuánto pesa este proyecto?” |
| IPs del equipo | `192.168.1.42 → 192.168.1.1 → 🇨🇱 1.2.3.4` en la línea de tok/s, a la izquierda y bajo la info de consumo (refresco cada 5 min); `/ip` consulta al momento |
| uso del proveedor | con proveedor `openkodo` o `commandcode`, línea de status con plan y barras de consumo `5h`, `7d` y `plan` (ej. `Go · 5h ░░░░░░░░ 2% · 7d ██░░░░░░ 29% · plan ██░░░░░░ 21%` / `Command Code · 5h ░░░░░░░░ 1% · 7d ░░░░░░░░ 1% · plan ░░░░░░░░ 1%`), en su propia línea al final del footer (bajo tiempos/estadísticas), refresco cada 45s; con otros proveedores no se muestra |
| quit | `/exit` |
| cambios del repo | `/diff` — muestra/oculta widget sobre el editor con todos los cambios del repositorio respecto a `HEAD` (staged + unstaged + untracked), diff neto por archivo (`+N` verde / `-M` rojo) y total; se actualiza en vivo mientras está visible |
| CVE exploit / PoC | `/expoc` then provide a CVE ID |
| CVE threat intel | `/threat` then provide a CVE ID |

## Development

```bash
node test/exec-time.test.ts    # self-check for exec-time (ttft / answ / tools / total)
node test/tokps.test.ts          # self-check for the tok/s calculations
node test/branch-status.test.ts  # self-check for the footer branch segment
node test/dir-size.test.ts       # self-check for dir-size (GB/MB/KB)
node test/network-ip.test.ts    # self-check for network-ip (fetch falso, sin red)
node test/diff.test.ts           # self-check for diff (/diff por líneas del repo)
node test/usage.test.ts         # self-check for usage (barras de uso de OpenKodo / Command Code)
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
