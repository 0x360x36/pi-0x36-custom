/**
 * Real-time tok/s indicator for the pi footer, ubicado bajo el modelo.
 *
 * Antes usaba ctx.ui.setStatus("tokps"/"tokps-stats") que renderiza como
 * tercera línea izquierda, ordenada alfabéticamente. Ahora usa
 * ctx.ui.setFooter() para replicar el footer nativo (pwd + stats + modelo)
 * y añadir una tercera línea alineada a la derecha, justo bajo el nombre
 * del modelo seleccionado — tok/s live, max y avg con gradiente. La IP
 * pública va a la izquierda de esa línea, bajo la info de consumo.
 *
 * Estimación chars/4 y gradiente:
 *   0 tok/s   → rojo   #ff0000
 *  50 tok/s   → verde  #00ff00
 * 100 tok/s   → cyan   #00ffff (capped; >100 stays cyan)
 * 0–50 rojo→verde, 50–100 verde→cyan (ponytail: linear RGB lerp O(1))
 *
 * Rama en pwd delegada a ./lib/git.ts (branchSegment + poller).
 */

import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { branchSegment, startGitPoller, type GitState } from "./lib/git.ts";
import {
	DU_POLL_MS,
	formatBytes,
	getDirSize,
	sizeGradientFg,
} from "./lib/dir-size.ts";
import { usagePctColor } from "./lib/usage.ts";
import {
	fetchExternalIp,
	formatNetworkChain,
	getGatewayIp,
	getLocalIp,
	IP_POLL_MS,
	type NetworkChain,
} from "./lib/network-ip.ts";

// ponytail: helpers inline para no depender de pi-tui en tests (strip ANSI + truncate simple, O(n))
export function stripAnsi(s: string): string {
	return s
		.replace(/\x1b\[[0-9;]*m/g, "")
		.replace(/\x1b\]8;;.*?\x1b\\/g, "")
		.replace(/\x1b\\/g, "");
}
function charWidth(ch: string): number {
	const cp = ch.codePointAt(0) ?? 0;
	if (cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f)) return 0;
	if (cp >= 0x300 && cp <= 0x36f) return 0;
	if (cp >= 0x1f1e6 && cp <= 0x1f1ff) return 1;
	if (
		(cp >= 0x1100 && cp <= 0x115f) ||
		(cp >= 0x2e80 && cp <= 0xa4cf) ||
		(cp >= 0xac00 && cp <= 0xd7a3) ||
		(cp >= 0xf900 && cp <= 0xfaff) ||
		(cp >= 0xfe10 && cp <= 0xfe19) ||
		(cp >= 0xfe30 && cp <= 0xfe6f) ||
		(cp >= 0xff00 && cp <= 0xff60) ||
		(cp >= 0xffe0 && cp <= 0xffe6) ||
		(cp >= 0x1f300 && cp <= 0x1faff) ||
		(cp >= 0x20000 && cp <= 0x3fffd)
	)
		return 2;
	return 1;
}
export function visibleWidth(s: string): number {
	let width = 0;
	for (const ch of stripAnsi(s)) width += charWidth(ch);
	return width;
}
function takeWidth(text: string, maxWidth: number): string {
	let out = "";
	let width = 0;
	for (const ch of text) {
		const w = charWidth(ch);
		if (width + w > maxWidth) break;
		out += ch;
		width += w;
	}
	return out;
}
export function truncateToWidth(
	s: string,
	maxWidth: number,
	ellipsis = "...",
): string {
	if (maxWidth <= 0) return "";
	if (visibleWidth(s) <= maxWidth) return s;
	const raw = stripAnsi(s);
	const ellipsisWidth = visibleWidth(ellipsis);
	if (ellipsisWidth >= maxWidth) return takeWidth(stripAnsi(ellipsis), maxWidth);
	return `${takeWidth(raw, maxWidth - ellipsisWidth)}${ellipsis}`;
}

const CHARS_PER_TOKEN = 4;
// ventana mínima de medida: con 300ms un solo burst daba 2000+ tok/s falsos
const MIN_ELAPSED_MS = 800;
// hueco entre deltas que todavía cuenta como generación activa (un tick de red, no una tool)
const IDLE_GAP_MS = 600;
// techo de plausibilidad: por encima de esto es un burst, no generación continua
const MAX_TOK_PER_SEC = 500;
const THROTTLE_MS = 100;
const GRADIENT_GREEN_AT = 50;
const GRADIENT_CYAN_AT = 100;

export function estimateTokPerSec(chars: number, elapsedMs: number): number {
	if (elapsedMs <= 0) return 0;
	return chars / CHARS_PER_TOKEN / (elapsedMs / 1000);
}

export function sessionAverage(
	cumTokens: number,
	cumTimeMs: number,
	turnTokens: number,
	turnElapsedMs: number,
): number {
	const ms = cumTimeMs + turnElapsedMs;
	if (ms <= 0) return 0;
	return (cumTokens + turnTokens) / (ms / 1000);
}

export function tokensFromChars(chars: number): number {
	return chars / CHARS_PER_TOKEN;
}

// solo el hueco entre deltas de generación continua suma al elapsed: tras una
// tool el gap es grande y no debe diluir el tok/s
export function accumulateActiveMs(
	activeMs: number,
	gapMs: number,
	idleGapMs = IDLE_GAP_MS,
): number {
	return gapMs <= idleGapMs ? activeMs + gapMs : activeMs;
}

// ponytail: linear RGB lerp, O(1). Escala 0→50 rojo→verde, 50→100 verde→cyan.
export function tokGradientRgb(tps: number): {
	r: number;
	g: number;
	b: number;
} {
	const v = Math.max(0, tps);
	if (v <= GRADIENT_GREEN_AT) {
		const f = v / GRADIENT_GREEN_AT;
		return { r: Math.round(255 * (1 - f)), g: Math.round(255 * f), b: 0 };
	}
	const f = Math.min(
		1,
		(v - GRADIENT_GREEN_AT) / (GRADIENT_CYAN_AT - GRADIENT_GREEN_AT),
	);
	return { r: 0, g: 255, b: Math.round(255 * f) };
}

function gradientFg(text: string, tps: number): string {
	const { r, g, b } = tokGradientRgb(tps);
	return `\x1b[38;2;${r};${g};${b}m${text}\x1b[39m`;
}

// helpers copiados de pi FooterComponent para no drift visual
export function formatTokens(count: number): string {
	if (count < 1000) return count.toString();
	if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1000000) return `${Math.round(count / 1000)}k`;
	if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
	return `${Math.round(count / 1000000)}M`;
}

function formatCwdForFooter(cwd: string, home: string | undefined): string {
	if (!home) return cwd;
	const resolvedCwd = resolve(cwd);
	const resolvedHome = resolve(home);
	const relativeToHome = relative(resolvedHome, resolvedCwd);
	const isInsideHome =
		relativeToHome === "" ||
		(relativeToHome !== ".." &&
			!relativeToHome.startsWith(`..${sep}`) &&
			!isAbsolute(relativeToHome));
	if (!isInsideHome) return cwd;
	return relativeToHome === "" ? "~" : `~${sep}${relativeToHome}`;
}

export function extensionStatusLines(
	entries: Iterable<[string, string]>,
): string[] {
	const clean = (text: string) =>
		text.replace(/[\r\n\t]/g, " ").replace(/ +/g, " ").trim();
	const sorted = Array.from(entries).sort(([a], [b]) => a.localeCompare(b));
	const other = sorted
		.filter(([key]) => key !== "usage")
		.map(([, text]) => clean(text))
		.filter(Boolean);
	const usage = sorted.find(([key]) => key === "usage")?.[1];
	const lines: string[] = [];
	if (other.length) lines.push(other.join(" "));
	const usageLine = usage ? clean(usage) : "";
	if (usageLine) lines.push(usageLine);
	return lines;
}

type UsageEntry = {
	type: string;
	message?: {
		role: string;
		usage?: {
			input: number;
			output: number;
			cacheRead: number;
			cacheWrite: number;
			cost?: { total: number };
		};
	};
	usage?: {
		input?: number;
		output?: number;
		cacheRead?: number;
		cacheWrite?: number;
		cost?: number | { total: number };
	};
};

type UsageTotals = {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
};

function sumUsageEntries(entries: UsageEntry[]): {
	totals: UsageTotals;
	latestCacheHitRate: number | undefined;
} {
	const totals: UsageTotals = {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0,
	};
	let latestCacheHitRate: number | undefined;
	for (const entry of entries) {
		if (
			entry.type === "message" &&
			entry.message?.role === "assistant" &&
			entry.message.usage
		) {
			const u = entry.message.usage;
			totals.input += u.input ?? 0;
			totals.output += u.output ?? 0;
			totals.cacheRead += u.cacheRead ?? 0;
			totals.cacheWrite += u.cacheWrite ?? 0;
			totals.cost += (u.cost as { total: number } | undefined)?.total ?? 0;
			const latestPromptTokens =
				(u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
			latestCacheHitRate =
				latestPromptTokens > 0
					? ((u.cacheRead ?? 0) / latestPromptTokens) * 100
					: undefined;
		} else if (
			entry.type === "message" &&
			entry.message?.role === "toolResult" &&
			(entry.message as { usage?: unknown }).usage
		) {
			const u = (entry.message as { usage: NonNullable<UsageEntry["usage"]> })
				.usage;
			totals.input += u.input ?? 0;
			totals.output += u.output ?? 0;
			totals.cacheRead += u.cacheRead ?? 0;
			totals.cacheWrite += u.cacheWrite ?? 0;
			const c = u.cost;
			totals.cost +=
				typeof c === "number"
					? c
					: ((c as { total: number } | undefined)?.total ?? 0);
		} else if (
			(entry.type === "branch_summary" ||
				entry.type === "compaction" ||
				entry.type === "usage") &&
			entry.usage
		) {
			const u = entry.usage;
			totals.input += u.input ?? 0;
			totals.output += u.output ?? 0;
			totals.cacheRead += u.cacheRead ?? 0;
			totals.cacheWrite += u.cacheWrite ?? 0;
			const c = u.cost;
			totals.cost +=
				typeof c === "number"
					? c
					: ((c as { total: number } | undefined)?.total ?? 0);
		}
	}
	return { totals, latestCacheHitRate };
}

/** Cache hit invertido: más alto es mejor (espejo de usagePctColor 85/60). */
export function cacheHitColor(pct: number): "success" | "warning" | "error" {
	if (pct >= 85) return "success";
	if (pct >= 60) return "warning";
	return "error";
}

export default function (pi: ExtensionAPI) {
	let streaming = false; // hay un turno abierto (incluye tool execution)
	let chars = 0;
	let startTime = 0;
	let lastPaint = 0;
	// el elapsed solo acumula tiempo con deltas: el turno abarca también la
	// ejecución de tools y ahí tok/s debe quedarse quieto, no desplomarse
	let activeMs = 0;
	let lastDeltaAt = 0;
	let cumTokens = 0;
	let cumTimeMs = 0;
	let maxTokPerSec = 0;

	// refs vivas para el footer custom — se setean en session_start
	let liveCtx: ExtensionContext | null = null;
	let tuiRef: { requestRender: () => void } | null = null;
	let gitState: GitState = {};
	let stopGitPoller: (() => void) | null = null;
	let dirBytes: number | null = null;
	let dirPollTimer: ReturnType<typeof setInterval> | null = null;
	let dirInFlight = false;
	let networkChain: NetworkChain = { localIp: null, gatewayIp: null, externalIp: null };
	let ipPollTimer: ReturnType<typeof setInterval> | null = null;
	let ipInFlight = false;
	let sessionGeneration = 0;
	let usageCache: {
		key: string;
		totals: UsageTotals;
		latestCacheHitRate: number | undefined;
	} | null = null;

	const ensureDirtyPoller = () => {
		if (stopGitPoller) return;
		stopGitPoller = startGitPoller(
			() => liveCtx?.cwd,
			(next) => {
				gitState = next;
				requestRender();
			},
		);
	};

	const refreshDirSize = async () => {
		if (!liveCtx || dirInFlight) return;
		const gen = sessionGeneration;
		const cwd = liveCtx.cwd;
		dirInFlight = true;
		try {
			const bytes = await getDirSize(cwd);
			if (gen !== sessionGeneration) return;
			dirBytes = bytes;
			requestRender();
		} catch {
			// el footer nunca debe romper la UI; sin tamaño simplemente no se pinta
		} finally {
			if (gen === sessionGeneration) dirInFlight = false;
		}
	};

	const ensureDirPoller = () => {
		if (dirPollTimer) return;
		refreshDirSize();
		dirPollTimer = setInterval(refreshDirSize, DU_POLL_MS);
	};

	const stopDirPoller = () => {
		if (dirPollTimer) clearInterval(dirPollTimer);
		dirPollTimer = null;
		dirBytes = null;
	};

	const refreshNetworkIp = async () => {
		if (!liveCtx || ipInFlight) return;
		const gen = sessionGeneration;
		ipInFlight = true;
		try {
			const [localIp, gatewayIp, externalIp] = await Promise.all([
				Promise.resolve()
					.then(() => getLocalIp())
					.catch(() => null),
				getGatewayIp(),
				fetchExternalIp().catch(() => null),
			]);
			if (gen !== sessionGeneration) return;
			networkChain = {
				localIp,
				gatewayIp,
				externalIp: externalIp ?? networkChain.externalIp,
			};
			requestRender();
		} finally {
			if (gen === sessionGeneration) ipInFlight = false;
		}
	};

	const ensureIpPoller = () => {
		if (ipPollTimer) return;
		refreshNetworkIp();
		ipPollTimer = setInterval(refreshNetworkIp, IP_POLL_MS);
	};

	const stopIpPoller = () => {
		if (ipPollTimer) clearInterval(ipPollTimer);
		ipPollTimer = null;
		networkChain = { localIp: null, gatewayIp: null, externalIp: null };
	};

	const requestRender = () => tuiRef?.requestRender();

	// instala footer que replica el nativo y añade línea tok/s bajo el modelo (derecha)
	const installFooter = (ctx: ExtensionContext) => {
		liveCtx = ctx;
		ctx.ui.setFooter((tui, theme, footerData) => {
			// SAFETY: pi's footer TUI always exposes requestRender; the callback type only guarantees the interface.
			tuiRef = tui as unknown as { requestRender: () => void };
			const unsub = footerData.onBranchChange(() => tui.requestRender());
			return {
				dispose: () => {
					unsub();
					// SAFETY: same TUI object as above, compared by reference to clear tuiRef.
					if (tuiRef === (tui as unknown as { requestRender: () => void }))
						tuiRef = null;
				},
				invalidate() {},
				render(width: number): string[] {
					if (!liveCtx) return [theme.fg("dim", "~")];

					// --- línea 1: pwd (+branch +sessionName) ---
					const home = process.env.HOME || process.env.USERPROFILE;
					// path y session en dim; la rama controla su propio color
					// (verde limpia, ● amarillo=dirty, ● rojo=ahead) sin lavarse con dim
					let pwd = theme.fg("dim", formatCwdForFooter(liveCtx!.cwd, home));
					const branch = footerData.getGitBranch();
					pwd += branchSegment(branch, gitState, (text, color) =>
						color === "white"
							? `\x1b[38;2;255;255;255m${text}\x1b[39m`
							: theme.fg(color, text),
					);
					// tamaño del directorio a la derecha del estado de git — blanco→rojo 0–5 GB
					if (dirBytes !== null) {
						const human = formatBytes(dirBytes);
						pwd += ` ${sizeGradientFg(human, dirBytes)}`;
					}
					const sessionName = liveCtx!.sessionManager.getSessionName();
					if (sessionName) pwd += theme.fg("dim", ` • ${sessionName}`);
					const pwdLine = truncateToWidth(pwd, width, theme.fg("dim", "..."));

					// --- línea 2: stats izquierda + modelo derecha (copia de FooterComponent) ---
					// SAFETY: pi's SessionManager exposes these optional methods; the extension ctx type omits them.
					const sm = liveCtx!.sessionManager as unknown as {
						getEntries: () => UsageEntry[];
						getEntryCount?: () => number;
						getSessionId?: () => string;
						getLeafId?: () => string | null;
					};
					const entryCount = sm.getEntryCount?.();
					const cacheKey =
						entryCount === undefined
							? null
							: `${sm.getSessionId?.() ?? ""}\u0000${sm.getLeafId?.() ?? ""}\u0000${entryCount}`;
					let usageTotals: UsageTotals;
					let latestCacheHitRate: number | undefined;
					if (cacheKey && usageCache?.key === cacheKey) {
						usageTotals = usageCache.totals;
						latestCacheHitRate = usageCache.latestCacheHitRate;
					} else {
						const computed = sumUsageEntries(sm.getEntries());
						usageTotals = computed.totals;
						latestCacheHitRate = computed.latestCacheHitRate;
						if (cacheKey) usageCache = { key: cacheKey, ...computed };
					}

					// SAFETY: ExtensionContext carries these optional runtime fields; the public type omits some.
					const ctxAny = liveCtx as unknown as {
						getContextUsage?: () =>
							| {
									tokens: number | null;
									contextWindow: number;
									percent: number | null;
							  }
							| undefined;
						model?: {
							id: string;
							provider: string;
							reasoning?: boolean;
							contextWindow?: number;
						};
						thinkingLevel?: string;
						sessionManager: { getCwd: () => string };
					};
					const contextUsage = ctxAny.getContextUsage?.();
					const contextWindow =
						contextUsage?.contextWindow ?? ctxAny.model?.contextWindow ?? 0;
					const contextPercentValue = contextUsage?.percent ?? 0;
					const contextPercent =
						contextUsage?.percent == null ? "?" : contextPercentValue.toFixed(1);

					const statsParts: string[] = [];
					if (usageTotals.input)
						statsParts.push(`↑${formatTokens(usageTotals.input)}`);
					if (usageTotals.output)
						statsParts.push(`↓${formatTokens(usageTotals.output)}`);
					if (usageTotals.cacheRead)
						statsParts.push(`R${formatTokens(usageTotals.cacheRead)}`);
					if (usageTotals.cacheWrite)
						statsParts.push(`W${formatTokens(usageTotals.cacheWrite)}`);
					if (
						(usageTotals.cacheRead > 0 || usageTotals.cacheWrite > 0) &&
						latestCacheHitRate !== undefined
					) {
						statsParts.push(
							theme.fg(
								cacheHitColor(latestCacheHitRate),
								`CH${latestCacheHitRate.toFixed(1)}%`,
							),
						);
					}
					if (usageTotals.cost) statsParts.push(`$${usageTotals.cost.toFixed(3)}`);
					const ctxPctDisplay =
						contextPercent === "?"
							? `?/${formatTokens(contextWindow)}`
							: `${contextPercent}%/${formatTokens(contextWindow)}`;
					const ctxStr =
						contextPercent === "?"
							? ctxPctDisplay
							: theme.fg(usagePctColor(contextPercentValue), ctxPctDisplay);
					statsParts.push(ctxStr);

					let statsLeft = statsParts.join(" ");
					let statsLeftWidth = visibleWidth(statsLeft);
					if (statsLeftWidth > width) {
						statsLeft = truncateToWidth(statsLeft, width, "...");
						statsLeftWidth = visibleWidth(statsLeft);
					}

					const modelName = ctxAny.model?.id || "no-model";
					const minPadding = 2;
					let rightSideWithoutProvider = modelName;
					if (ctxAny.model?.reasoning) {
						const lvl = ctxAny.thinkingLevel || "off";
						rightSideWithoutProvider =
							lvl === "off" ? `${modelName} • thinking off` : `${modelName} • ${lvl}`;
					}
					let rightSide = rightSideWithoutProvider;
					if (footerData.getAvailableProviderCount() > 1 && ctxAny.model) {
						const withProv = `(${ctxAny.model.provider}) ${rightSideWithoutProvider}`;
						if (statsLeftWidth + minPadding + visibleWidth(withProv) <= width)
							rightSide = withProv;
					}
					const rightSideWidth = visibleWidth(rightSide);
					const totalNeeded = statsLeftWidth + minPadding + rightSideWidth;
					let statsLine: string;
					if (totalNeeded <= width) {
						const padding = " ".repeat(width - statsLeftWidth - rightSideWidth);
						statsLine = statsLeft + padding + rightSide;
					} else {
						const availableForRight = width - statsLeftWidth - minPadding;
						if (availableForRight > 0) {
							const truncatedRight = truncateToWidth(rightSide, availableForRight, "");
							const pad = " ".repeat(
								Math.max(0, width - statsLeftWidth - visibleWidth(truncatedRight)),
							);
							statsLine = statsLeft + pad + truncatedRight;
						} else {
							statsLine = statsLeft;
						}
					}
					const dimStatsLeft = theme.fg("dim", statsLeft);
					const remainder = statsLine.slice(statsLeft.length);
					const dimRemainder = theme.fg("dim", remainder);
					const statsLineColored = dimStatsLeft + dimRemainder;

					// --- línea 3: tok/s bajo el modelo, alineado a la derecha ---
					// durante tools / red sin deltas el elapsed se congela → live se mantiene
					const elapsed = activeMs;
					const live =
						elapsed >= MIN_ELAPSED_MS ? estimateTokPerSec(chars, elapsed) : 0;
					const avg = sessionAverage(
						cumTokens,
						cumTimeMs,
						streaming ? tokensFromChars(chars) : 0,
						streaming ? activeMs : 0,
					);
					const tokLine =
						`${theme.fg("dim", "tok/s ")}${gradientFg(live.toFixed(1), live)}` +
						`${theme.fg("dim", "  max ")}${gradientFg(maxTokPerSec.toFixed(1), maxTokPerSec)}` +
						`${theme.fg("dim", "  avg ")}${gradientFg(avg.toFixed(1), avg)}`;
					const tokLineWidth = visibleWidth(tokLine);
					// línea 3: cadena local → gateway → pública (con bandera) a la izquierda
					// bajo el consumo, tok/s a la derecha; la cadena se recorta si no cabe.
					const hasNetwork = Boolean(
						networkChain.localIp || networkChain.gatewayIp || networkChain.externalIp,
					);
					const ipSeg = hasNetwork
						? theme.fg("dim", formatNetworkChain(networkChain))
						: "";
					const maxIpWidth = Math.max(0, width - tokLineWidth - 2);
					const ipTrimmed =
						ipSeg && visibleWidth(ipSeg) > maxIpWidth
							? truncateToWidth(ipSeg, maxIpWidth, theme.fg("dim", "..."))
							: ipSeg;
					const ipWidth = visibleWidth(ipTrimmed);
					const line3 =
						ipTrimmed && ipWidth + 2 + tokLineWidth <= width
							? ipTrimmed + " ".repeat(width - ipWidth - tokLineWidth) + tokLine
							: truncateToWidth(
									" ".repeat(Math.max(0, width - tokLineWidth)) + tokLine,
									width,
									theme.fg("dim", "..."),
								);

					const lines = [pwdLine, statsLineColored, line3];
					// statuses de extensiones (ctx.ui.setStatus), como en el footer nativo;
					// usage va en su propia línea, al final (bajo tiempos/estadísticas)
					for (const statusLine of extensionStatusLines(
						footerData.getExtensionStatuses().entries(),
					)) {
						lines.push(
							truncateToWidth(statusLine, width, theme.fg("dim", "...")),
						);
					}
					return lines;
				},
			};
		});
	};

	pi.on("session_start", (_e, ctx) => {
		sessionGeneration++;
		if (stopGitPoller) {
			stopGitPoller();
			stopGitPoller = null;
		}
		stopDirPoller();
		stopIpPoller();
		dirInFlight = false;
		ipInFlight = false;
		usageCache = null;
		cumTokens = 0;
		cumTimeMs = 0;
		maxTokPerSec = 0;
		streaming = false;
		chars = 0;
		startTime = 0;
		lastPaint = 0;
		activeMs = 0;
		lastDeltaAt = 0;
		installFooter(ctx);
		ensureDirtyPoller();
		ensureDirPoller();
		ensureIpPoller();
		requestRender();
	});

	pi.on("turn_start", () => {
		streaming = true;
		chars = 0;
		startTime = performance.now();
		lastPaint = 0;
		activeMs = 0;
		lastDeltaAt = startTime;
		requestRender();
	});

	pi.on("message_update", (event) => {
		if (!streaming) return;
		const ev = (
			event as { assistantMessageEvent: { type: string; delta: string } }
		).assistantMessageEvent;
		if (
			ev.type !== "text_delta" &&
			ev.type !== "thinking_delta" &&
			ev.type !== "toolcall_delta"
		)
			return;
		chars += ev.delta.length;
		const now = performance.now();
		// el hueco hasta el delta anterior solo cuenta si fue generación continua:
		// tras una tool el gap es grande y no debe diluir el tok/s
		const gap = now - lastDeltaAt;
		activeMs = accumulateActiveMs(activeMs, gap);
		lastDeltaAt = now;
		if (activeMs < MIN_ELAPSED_MS || now - lastPaint < THROTTLE_MS) return;
		lastPaint = now;
		const tokPerSec = estimateTokPerSec(chars, activeMs);
		// el max nunca baja: un burst corto (un bloque de golpe) no puede fijar el pico
		if (tokPerSec >= maxTokPerSec && tokPerSec <= MAX_TOK_PER_SEC)
			maxTokPerSec = tokPerSec;
		requestRender();
	});

	pi.on("turn_end", () => {
		streaming = false;
		cumTokens += tokensFromChars(chars);
		// misma ventana activa que el avg en vivo: tools y idle final no se acumulan
		cumTimeMs += activeMs;
		requestRender();
	});

	pi.on("model_select", () => requestRender());
	pi.on("thinking_level_select", () => requestRender());

	// sin esto, el setInterval sobrevive al /reload y el viejo liveCtx queda
	// stale → assertActive lanza dentro del timer y tumba el proceso.
	pi.on("session_shutdown", () => {
		sessionGeneration++;
		dirInFlight = false;
		ipInFlight = false;
		usageCache = null;
		if (stopGitPoller) {
			stopGitPoller();
			stopGitPoller = null;
		}
		stopDirPoller();
		stopIpPoller();
	});
}
