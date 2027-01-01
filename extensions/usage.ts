/**
 * usage — barra en el footer con el consumo del proveedor activo.
 *
 * - openkodo: lee baseUrl/apiKey de ~/.pi/agent/models.json (o
 *   PI_CODING_AGENT_DIR) y consulta GET <base>/api/plugin/usage.
 * - commandcode: lee baseUrl/apiKey de models.json y consulta
 *   GET /v1/billing/credits + GET /v1/usage/summary en api.commandcode.ai.
 * Muestra plan + barras de 5h, 7d y plan (mensual) vía ctx.ui.setStatus("usage")
 * cada 45s. Para otros proveedores no muestra nada.
 */

import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
	COMMANDCODE_PROVIDER,
	DEFAULT_COMMANDCODE_BASE_URL,
	DEFAULT_OPENKODO_BASE_URL,
	fetchCommandCodeUsage,
	fetchOpenKodoUsage,
	formatUsageStatus,
	loadCommandCodeConfig,
	loadOpenKodoConfig,
	OPENKODO_PROVIDER,
	usageEndpoint,
	usagePctColor,
	USAGE_POLL_MS,
	USAGE_STATUS_KEY,
	type UsageSnapshot,
} from "./lib/usage.ts";

type UsageProvider = typeof OPENKODO_PROVIDER | typeof COMMANDCODE_PROVIDER;

function providerKind(provider: string | undefined): UsageProvider | null {
	const p = provider?.toLowerCase();
	if (p === OPENKODO_PROVIDER) return OPENKODO_PROVIDER;
	if (p === COMMANDCODE_PROVIDER) return COMMANDCODE_PROVIDER;
	return null;
}

function styleFor(ctx: ExtensionContext) {
	return {
		color: (pct: number, text: string) =>
			ctx.ui.theme.fg(usagePctColor(pct), text),
		dim: (text: string) => ctx.ui.theme.fg("dim", text),
		accent: (text: string) => ctx.ui.theme.fg("accent", text),
		delta: (text: string) => ctx.ui.theme.fg("accent", text),
	};
}

async function resolveProviderConfig(
	ctx: ExtensionContext,
	provider: UsageProvider,
): Promise<{ baseUrl: string; apiKey: string } | null> {
	const config =
		provider === OPENKODO_PROVIDER
			? await loadOpenKodoConfig()
			: await loadCommandCodeConfig();
	const modelBase = (ctx.model as { baseUrl?: unknown } | undefined)?.baseUrl;
	const fallbackBase =
		provider === OPENKODO_PROVIDER
			? DEFAULT_OPENKODO_BASE_URL
			: DEFAULT_COMMANDCODE_BASE_URL;
	const baseUrl =
		config?.baseUrl ??
		(typeof modelBase === "string" && modelBase.trim()
			? modelBase
			: fallbackBase);
	let apiKey = config?.apiKey ?? null;
	if (!apiKey) {
		try {
			apiKey =
				(await ctx.modelRegistry?.getApiKeyForProvider?.(provider)) ?? null;
		} catch {
			apiKey = null;
		}
	}
	if (!apiKey) return null;
	return { baseUrl, apiKey };
}

export default function (pi: ExtensionAPI) {
	let liveCtx: ExtensionContext | null = null;
	let timer: ReturnType<typeof setInterval> | null = null;
	let inFlight = false;
	let generation = 0;
	let activeProvider: UsageProvider | null = null;
	let baseline: UsageSnapshot | null = null;

	const stop = (clearStatus: boolean) => {
		if (timer) clearInterval(timer);
		timer = null;
		generation++;
		inFlight = false;
		if (clearStatus && liveCtx)
			liveCtx.ui.setStatus(USAGE_STATUS_KEY, undefined);
	};

	const refresh = async (
		ctx: ExtensionContext,
		gen: number,
		provider: UsageProvider,
	) => {
		if (inFlight) return;
		inFlight = true;
		try {
			const cfg = await resolveProviderConfig(ctx, provider);
			if (gen !== generation) return;
			if (!cfg) {
				ctx.ui.setStatus(
					USAGE_STATUS_KEY,
					ctx.ui.theme.fg("dim", `usage ${provider}: sin apiKey/baseUrl`),
				);
				return;
			}
			const usage =
				provider === OPENKODO_PROVIDER
					? await fetchOpenKodoUsage(cfg.apiKey, usageEndpoint(cfg.baseUrl))
					: await fetchCommandCodeUsage(cfg.apiKey, cfg.baseUrl);
			if (gen !== generation) return;
			baseline ??= {
				window5hPct: usage.window5hPct,
				window7dPct: usage.window7dPct,
				planUsedPct: usage.planUsedPct,
			};
			ctx.ui.setStatus(
				USAGE_STATUS_KEY,
				formatUsageStatus(usage, styleFor(ctx), baseline),
			);
		} catch (err) {
			if (gen !== generation) return;
			const msg = err instanceof Error ? err.message : String(err);
			const clean = msg.replace(/[\r\n\t]/g, " ").slice(0, 80);
			ctx.ui.setStatus(
				USAGE_STATUS_KEY,
				ctx.ui.theme.fg("dim", `usage ${provider} ⚠ ${clean}`),
			);
		} finally {
			if (gen === generation) inFlight = false;
		}
	};

	const start = (ctx: ExtensionContext, provider: UsageProvider) => {
		const sameProvider = provider === activeProvider;
		stop(false);
		if (!sameProvider) baseline = null;
		activeProvider = provider;
		const gen = generation;
		const run = () => {
			void refresh(ctx, gen, provider);
		};
		run();
		timer = setInterval(run, USAGE_POLL_MS);
	};

	const sync = (ctx: ExtensionContext, provider: string | undefined) => {
		liveCtx = ctx;
		const kind = providerKind(provider);
		if (kind) {
			start(ctx, kind);
		} else {
			activeProvider = null;
			baseline = null;
			stop(true);
		}
	};

	pi.on("session_start", (_event, ctx) => {
		sync(ctx, ctx.model?.provider);
	});

	pi.on("model_select", (event, ctx) => {
		const provider =
			(event as { model?: { provider?: string } }).model?.provider ??
			ctx.model?.provider;
		sync(ctx, provider);
	});

	// sin esto el setInterval sobrevive al /reload
	pi.on("session_shutdown", () => {
		stop(false);
		liveCtx = null;
		activeProvider = null;
		baseline = null;
	});
}
