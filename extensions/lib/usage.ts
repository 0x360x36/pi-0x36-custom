/**
 * usage — helpers puros para la extensión usage: lee la config de OpenKodo /
 * Command Code en ~/.pi/agent/models.json, consulta sus endpoints de usage
 * y formatea las barras de consumo (5h / 7d / plan). Testeable sin red ni TUI.
 */

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const USAGE_STATUS_KEY = "usage";
export const OPENKODO_PROVIDER = "openkodo";
export const OPENKODO_USAGE_PATH = "/api/plugin/usage";
export const DEFAULT_OPENKODO_BASE_URL = "https://api.openkodo.ai/v1";
export const COMMANDCODE_PROVIDER = "commandcode";
export const COMMANDCODE_CREDITS_PATH = "/v1/billing/credits";
export const COMMANDCODE_SUMMARY_PATH = "/v1/usage/summary";
export const DEFAULT_COMMANDCODE_BASE_URL =
	"https://api.commandcode.ai/provider/v1";
export const USAGE_POLL_MS = 45_000; // 30–60s recomendado; límite 60 req/min
export const USAGE_TIMEOUT_MS = 10_000;
export const USAGE_BAR_WIDTH = 8;

export type FetchLike = (
	url: string,
	init?: {
		headers?: Record<string, string>;
		signal?: AbortSignal;
	},
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export interface ProviderUsage {
	plan: string;
	planUsedPct: number;
	window5hPct: number;
	window7dPct: number;
	resets5hAt: string | null;
	resets7dAt: string | null;
	periodEnd: string | null;
}

export interface ProviderConfig {
	baseUrl: string;
	apiKey: string | null;
}

export type OpenKodoConfig = ProviderConfig;

function pct(v: unknown): number | null {
	return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export function parseUsage(body: string): ProviderUsage | null {
	let data: unknown;
	try {
		data = JSON.parse(body);
	} catch {
		return null;
	}
	if (typeof data !== "object" || data === null) return null;
	const r = data as Record<string, unknown>;
	const planUsedPct = pct(r.plan_used_pct);
	const window5hPct = pct(r.window_5h_used_pct);
	const window7dPct = pct(r.window_7d_used_pct);
	if (planUsedPct === null || window5hPct === null || window7dPct === null)
		return null;
	const str = (v: unknown) => (typeof v === "string" ? v : null);
	return {
		plan: typeof r.plan === "string" ? r.plan : "",
		planUsedPct,
		window5hPct,
		window7dPct,
		resets5hAt: str(r.resets_5h_at),
		resets7dAt: str(r.resets_7d_at),
		periodEnd: str(r.period_end),
	};
}

/** Deriva el endpoint de usage desde el baseUrl configurado en models.json. */
export function usageEndpoint(baseUrl: string): string {
	const url = new URL(baseUrl.trim());
	// nota oficial: api.openkodo.dev es legacy; el dominio documentado es .ai
	if (url.hostname === "api.openkodo.dev") url.hostname = "api.openkodo.ai";
	const path = url.pathname
		.replace(/\/+$/, "")
		.replace(/\/v1$/i, "")
		.replace(/\/+$/, "");
	url.pathname = `${path}${OPENKODO_USAGE_PATH}`;
	url.search = "";
	url.hash = "";
	return url.toString();
}

/** Resuelve literal / $VAR / ${VAR} de models.json (sin ejecutar !command). */
export function resolveConfigValue(
	raw: string,
	env: Record<string, string | undefined> = process.env,
): string | null {
	const value = raw.trim();
	if (!value) return null;
	// shortcut: no ejecutamos comandos !command de models.json; la extensión cae a modelRegistry
	if (value.startsWith("!")) return null;
	let missing = false;
	const out = value.replace(
		/\$\$|\$!|\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g,
		(match, braced: string | undefined, bare: string | undefined) => {
			if (match === "$$") return "$";
			if (match === "$!") return "!";
			const name = braced ?? bare ?? "";
			const v = env[name];
			if (v === undefined) {
				missing = true;
				return "";
			}
			return v;
		},
	);
	return missing ? null : out;
}

export function parseProviderConfig(
	json: string,
	providerId: string,
	env: Record<string, string | undefined> = process.env,
): ProviderConfig | null {
	let data: unknown;
	try {
		data = JSON.parse(json);
	} catch {
		return null;
	}
	if (typeof data !== "object" || data === null) return null;
	const providers = (data as Record<string, unknown>).providers;
	if (typeof providers !== "object" || providers === null) return null;
	const map = providers as Record<string, unknown>;
	const wanted = providerId.toLowerCase();
	const raw =
		map[providerId] ??
		Object.entries(map).find(([key]) => key.toLowerCase() === wanted)?.[1];
	if (typeof raw !== "object" || raw === null) return null;
	const p = raw as Record<string, unknown>;
	const baseUrl = typeof p.baseUrl === "string" ? p.baseUrl.trim() : "";
	if (!baseUrl) return null;
	const apiKey =
		typeof p.apiKey === "string" ? resolveConfigValue(p.apiKey, env) : null;
	return { baseUrl, apiKey };
}

export function parseOpenKodoConfig(
	json: string,
	env: Record<string, string | undefined> = process.env,
): OpenKodoConfig | null {
	return parseProviderConfig(json, OPENKODO_PROVIDER, env);
}

export function parseCommandCodeConfig(
	json: string,
	env: Record<string, string | undefined> = process.env,
): ProviderConfig | null {
	return parseProviderConfig(json, COMMANDCODE_PROVIDER, env);
}

export function openKodoConfigPath(
	env: Record<string, string | undefined> = process.env,
): string {
	const dir =
		env.PI_CODING_AGENT_DIR?.trim() ||
		join(env.HOME || env.USERPROFILE || homedir(), ".pi", "agent");
	return join(dir, "models.json");
}

export async function loadProviderConfig(
	providerId: string,
	path: string = openKodoConfigPath(),
	env: Record<string, string | undefined> = process.env,
): Promise<ProviderConfig | null> {
	try {
		return parseProviderConfig(await readFile(path, "utf8"), providerId, env);
	} catch {
		return null;
	}
}

export async function loadOpenKodoConfig(
	path: string = openKodoConfigPath(),
	env: Record<string, string | undefined> = process.env,
): Promise<OpenKodoConfig | null> {
	return loadProviderConfig(OPENKODO_PROVIDER, path, env);
}

export async function loadCommandCodeConfig(
	path: string = openKodoConfigPath(),
	env: Record<string, string | undefined> = process.env,
): Promise<ProviderConfig | null> {
	return loadProviderConfig(COMMANDCODE_PROVIDER, path, env);
}

export async function fetchOpenKodoUsage(
	apiKey: string,
	endpoint: string,
	f: FetchLike = fetch,
	timeoutMs: number = USAGE_TIMEOUT_MS,
): Promise<ProviderUsage> {
	const res = await f(endpoint, {
		headers: {
			Authorization: `Bearer ${apiKey}`,
			Accept: "application/json",
		},
		signal: AbortSignal.timeout(timeoutMs),
	});
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	const usage = parseUsage(await res.text());
	if (!usage) throw new Error("respuesta de usage inválida");
	return usage;
}

function apiBase(baseUrl: string): string {
	const url = new URL(baseUrl.trim());
	url.pathname = url.pathname
		.replace(/\/+$/, "")
		.replace(/\/(?:provider\/)?v1$/i, "")
		.replace(/\/+$/, "");
	url.search = "";
	url.hash = "";
	return url.toString().replace(/\/$/, "");
}

/** Deriva los endpoints de Command Code desde el baseUrl de models.json. */
export function commandCodeEndpoints(baseUrl: string): {
	credits: string;
	summary: string;
} {
	const base = apiBase(baseUrl);
	return {
		credits: `${base}${COMMANDCODE_CREDITS_PATH}`,
		summary: `${base}${COMMANDCODE_SUMMARY_PATH}`,
	};
}

export interface CommandCodeWindow {
	used: number;
	cap: number;
	resetAt: number | null;
}

export interface CommandCodeCredits {
	fiveHour: CommandCodeWindow;
	weekly: CommandCodeWindow;
	monthlyRemaining: number | null;
}

export interface CommandCodeSummary {
	monthlyUsed: number;
	periodStart: string | null;
}

function finiteNum(v: unknown): number | null {
	return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function parseWindow(raw: unknown): CommandCodeWindow | null {
	if (typeof raw !== "object" || raw === null) return null;
	const r = raw as Record<string, unknown>;
	const used = finiteNum(r.used);
	const cap = finiteNum(r.cap);
	if (used === null || cap === null) return null;
	return { used, cap, resetAt: finiteNum(r.resetAt) };
}

export function parseCommandCodeCredits(
	body: string,
): CommandCodeCredits | null {
	let data: unknown;
	try {
		data = JSON.parse(body);
	} catch {
		return null;
	}
	if (typeof data !== "object" || data === null) return null;
	const r = data as Record<string, unknown>;
	const credits = r.credits;
	const limits = r.windowLimits;
	if (typeof limits !== "object" || limits === null) return null;
	const l = limits as Record<string, unknown>;
	const fiveHour = parseWindow(l.fiveHour);
	const weekly = parseWindow(l.weekly);
	if (!fiveHour || !weekly) return null;
	const monthlyRemaining =
		typeof credits === "object" && credits !== null
			? finiteNum((credits as Record<string, unknown>).monthlyCredits)
			: null;
	return { fiveHour, weekly, monthlyRemaining };
}

export function parseCommandCodeSummary(
	body: string,
): CommandCodeSummary | null {
	let data: unknown;
	try {
		data = JSON.parse(body);
	} catch {
		return null;
	}
	if (typeof data !== "object" || data === null) return null;
	const r = data as Record<string, unknown>;
	const used =
		finiteNum(r.totalMonthlyCredits) ??
		finiteNum(r.totalCredits) ??
		finiteNum(r.totalCost);
	if (used === null) return null;
	return {
		monthlyUsed: used,
		periodStart: typeof r.periodStart === "string" ? r.periodStart : null,
	};
}

function windowPct(window: CommandCodeWindow): number {
	return window.cap > 0 ? (window.used / window.cap) * 100 : 0;
}

function isoFromMs(ms: number | null): string | null {
	if (ms === null || !Number.isFinite(ms)) return null;
	const date = new Date(ms);
	return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function buildCommandCodeUsage(
	credits: CommandCodeCredits,
	summary: CommandCodeSummary,
): ProviderUsage {
	const monthlyCap =
		credits.monthlyRemaining !== null
			? credits.monthlyRemaining + summary.monthlyUsed
			: 0;
	const monthlyPct =
		monthlyCap > 0 ? (summary.monthlyUsed / monthlyCap) * 100 : 0;
	return {
		plan: "Command Code",
		planUsedPct: monthlyPct,
		window5hPct: windowPct(credits.fiveHour),
		window7dPct: windowPct(credits.weekly),
		resets5hAt: isoFromMs(credits.fiveHour.resetAt),
		resets7dAt: isoFromMs(credits.weekly.resetAt),
		periodEnd: null,
	};
}

export async function fetchCommandCodeUsage(
	apiKey: string,
	baseUrl: string,
	f: FetchLike = fetch,
	timeoutMs: number = USAGE_TIMEOUT_MS,
): Promise<ProviderUsage> {
	const { credits: creditsUrl, summary: summaryUrl } =
		commandCodeEndpoints(baseUrl);
	const headers = {
		Authorization: `Bearer ${apiKey}`,
		Accept: "application/json",
	};
	const signal = AbortSignal.timeout(timeoutMs);
	const [creditsRes, summaryRes] = await Promise.all([
		f(creditsUrl, { headers, signal }),
		f(summaryUrl, { headers, signal }),
	]);
	if (!creditsRes.ok)
		throw new Error(`HTTP ${creditsRes.status} (credits)`);
	if (!summaryRes.ok) throw new Error(`HTTP ${summaryRes.status} (summary)`);
	const credits = parseCommandCodeCredits(await creditsRes.text());
	if (!credits) throw new Error("respuesta de credits inválida");
	const summary = parseCommandCodeSummary(await summaryRes.text());
	if (!summary) throw new Error("respuesta de summary inválida");
	return buildCommandCodeUsage(credits, summary);
}

export function usageBar(pctValue: number, width = USAGE_BAR_WIDTH): string {
	const value = Number.isFinite(pctValue)
		? Math.max(0, Math.min(100, pctValue))
		: 0;
	const filled = Math.round((value / 100) * width);
	return "█".repeat(filled) + "░".repeat(Math.max(0, width - filled));
}

export function usagePctColor(
	pctValue: number,
): "success" | "warning" | "error" {
	if (pctValue >= 85) return "error";
	if (pctValue >= 60) return "warning";
	return "success";
}

export type UsageSnapshot = Pick<
	ProviderUsage,
	"window5hPct" | "window7dPct" | "planUsedPct"
>;

/** Baseline de la sesión + marcas de reset para re-anclarla al cambiar la ventana. */
export interface UsageBaseline extends UsageSnapshot {
	resets5hAt: string | null;
	resets7dAt: string | null;
	periodEnd: string | null;
}

export interface UsageStyle {
	color?: (pct: number, text: string) => string;
	dim?: (text: string) => string;
	accent?: (text: string) => string;
	delta?: (text: string) => string;
}

function roundPct(value: number): number {
	return Math.round(value * 100) / 100;
}

/** Porcentaje con hasta 2 decimales, sin ceros sobrantes (30, 1.16, 1.5). */
export function formatUsagePct(value: number): string {
	if (!Number.isFinite(value)) return "0%";
	return `${roundPct(value)}%`;
}

function formatSessionDelta(
	value: number,
	baseline: number | undefined,
): string | null {
	if (
		baseline === undefined ||
		!Number.isFinite(baseline) ||
		!Number.isFinite(value)
	)
		return null;
	// redondea ambos lados como se muestran para que el delta coincida con lo visible
	const delta = roundPct(roundPct(value) - roundPct(baseline));
	return delta > 0 ? `+${delta}%` : null;
}

function anchorWindow(
	prevPct: number | undefined,
	prevReset: string | null | undefined,
	pct: number,
	reset: string | null,
): number {
	// ventana nueva o consumo reiniciado: el baseline arranca de cero acá
	if (prevPct === undefined || pct < prevPct) return pct;
	// sin marca de reset (null) no se puede detectar por timestamp: decide la caída del %
	if (prevReset && reset && reset !== prevReset) return pct;
	return prevPct;
}

/** Mantiene el baseline de la sesión y lo re-ancla cuando una ventana se resetea. */
export function updateUsageBaseline(
	prev: UsageBaseline | null,
	usage: ProviderUsage,
): UsageBaseline {
	return {
		window5hPct: anchorWindow(
			prev?.window5hPct,
			prev?.resets5hAt,
			usage.window5hPct,
			usage.resets5hAt,
		),
		window7dPct: anchorWindow(
			prev?.window7dPct,
			prev?.resets7dAt,
			usage.window7dPct,
			usage.resets7dAt,
		),
		planUsedPct: anchorWindow(
			prev?.planUsedPct,
			prev?.periodEnd,
			usage.planUsedPct,
			usage.periodEnd,
		),
		resets5hAt: usage.resets5hAt,
		resets7dAt: usage.resets7dAt,
		periodEnd: usage.periodEnd,
	};
}

export function formatUsageStatus(
	usage: ProviderUsage,
	style: UsageStyle = {},
	baseline: UsageSnapshot | null = null,
): string {
	const color = style.color ?? ((_p: number, text: string) => text);
	const dim = style.dim ?? ((text: string) => text);
	const accent = style.accent ?? dim;
	const deltaStyle = style.delta ?? accent;
	const segment = (name: string, value: number, base: number | undefined) => {
		const delta = formatSessionDelta(value, base);
		const suffix = delta ? ` ${deltaStyle(delta)}` : "";
		return `${dim(name)} ${color(value, usageBar(value))} ${color(value, formatUsagePct(value))}${suffix}`;
	};
	const parts: string[] = [];
	if (usage.plan) parts.push(accent(usage.plan));
	parts.push(segment("5h", usage.window5hPct, baseline?.window5hPct));
	parts.push(segment("7d", usage.window7dPct, baseline?.window7dPct));
	parts.push(segment("plan", usage.planUsedPct, baseline?.planUsedPct));
	return parts.join(dim(" · "));
}
