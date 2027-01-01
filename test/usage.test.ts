import assert from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	buildCommandCodeUsage,
	commandCodeEndpoints,
	fetchCommandCodeUsage,
	fetchOpenKodoUsage,
	formatUsageStatus,
	formatUsagePct,
	loadOpenKodoConfig,
	openKodoConfigPath,
	parseCommandCodeConfig,
	parseCommandCodeCredits,
	parseCommandCodeSummary,
	parseOpenKodoConfig,
	parseUsage,
	resolveConfigValue,
	updateUsageBaseline,
	usageBar,
	usageEndpoint,
	usagePctColor,
	type FetchLike,
} from "../extensions/lib/usage.ts";
import usageExtension from "../extensions/usage.ts";
import { extensionStatusLines } from "../extensions/tok-per-second.ts";

const sampleBody = JSON.stringify({
	api_version: 1,
	email: "user@example.com",
	plan: "Pro",
	plan_code: "pro",
	plan_used_pct: 5,
	window_5h_used_pct: 30,
	window_7d_used_pct: 20,
	resets_5h_at: "2026-01-01T05:00:00Z",
	resets_7d_at: "2026-01-08T00:00:00Z",
	period_end: "2026-02-01T00:00:00Z",
	requests_5h: 3,
	requests_limit_5h: 100,
	model_windows: [{ model: "example-model", used: 3, limit: 100 }],
});

// parseUsage — respuesta válida, basura y campos faltantes
assert.deepEqual(parseUsage(sampleBody), {
	plan: "Pro",
	planUsedPct: 5,
	window5hPct: 30,
	window7dPct: 20,
	resets5hAt: "2026-01-01T05:00:00Z",
	resets7dAt: "2026-01-08T00:00:00Z",
	periodEnd: "2026-02-01T00:00:00Z",
});
assert.equal(parseUsage("not json"), null);
assert.equal(parseUsage("null"), null);
assert.equal(parseUsage('{"error":"unauthorized"}'), null);
assert.equal(parseUsage('{"plan_used_pct":1,"window_5h_used_pct":2}'), null);

// usageEndpoint — baseUrl de models.json (con/sin /v1, trailing slash, .dev legacy)
assert.equal(
	usageEndpoint("https://api.openkodo.ai/v1"),
	"https://api.openkodo.ai/api/plugin/usage",
);
assert.equal(
	usageEndpoint("https://api.openkodo.ai/v1/"),
	"https://api.openkodo.ai/api/plugin/usage",
);
assert.equal(
	usageEndpoint("https://api.openkodo.ai"),
	"https://api.openkodo.ai/api/plugin/usage",
);
assert.equal(
	usageEndpoint("https://api.openkodo.dev/v1"),
	"https://api.openkodo.ai/api/plugin/usage",
);
assert.equal(
	usageEndpoint("https://proxy.example/openkodo/v1?x=1#y"),
	"https://proxy.example/openkodo/api/plugin/usage",
);

// resolveConfigValue — literal, $VAR, ${VAR}, escapes y !command no soportado
assert.equal(resolveConfigValue("ok_live_123", {}), "ok_live_123");
assert.equal(resolveConfigValue("$TOKEN", { TOKEN: "ok_env" }), "ok_env");
assert.equal(resolveConfigValue("${TOKEN}", { TOKEN: "ok_env" }), "ok_env");
assert.equal(resolveConfigValue("$MISSING", {}), null);
assert.equal(resolveConfigValue("$$FOO", {}), "$FOO");
assert.equal(resolveConfigValue("$!x", {}), "!x");
assert.equal(resolveConfigValue("!echo secret", {}), null);
assert.equal(resolveConfigValue("   ", {}), null);

// parseOpenKodoConfig — proveedor openkodo en models.json
const modelsJson = JSON.stringify({
	providers: {
		openkodo: {
			baseUrl: "https://api.openkodo.ai/v1",
			apiKey: "$OK_KEY",
		},
	},
});
assert.deepEqual(parseOpenKodoConfig(modelsJson, { OK_KEY: "ok_live_env" }), {
	baseUrl: "https://api.openkodo.ai/v1",
	apiKey: "ok_live_env",
});
assert.deepEqual(
	parseOpenKodoConfig(
		JSON.stringify({
			providers: { OpenKodo: { baseUrl: "https://api.openkodo.ai/v1", apiKey: "literal" } },
		}),
		{},
	),
	{ baseUrl: "https://api.openkodo.ai/v1", apiKey: "literal" },
);
assert.deepEqual(
	parseOpenKodoConfig(
		JSON.stringify({
			providers: { openkodo: { baseUrl: "https://api.openkodo.ai/v1", apiKey: "!echo x" } },
		}),
		{},
	),
	{ baseUrl: "https://api.openkodo.ai/v1", apiKey: null },
);
assert.equal(
	parseOpenKodoConfig(JSON.stringify({ providers: { other: { baseUrl: "x" } } }), {}),
	null,
);
assert.equal(parseOpenKodoConfig("not json", {}), null);
assert.equal(
	parseOpenKodoConfig(JSON.stringify({ providers: { openkodo: { apiKey: "x" } } }), {}),
	null,
);

// config path respeta PI_CODING_AGENT_DIR
assert.equal(
	openKodoConfigPath({ PI_CODING_AGENT_DIR: "/tmp/custom-agent" }),
	join("/tmp/custom-agent", "models.json"),
);

// loadOpenKodoConfig — archivo real en directorio temporal
const cfgDir = mkdtempSync(join(tmpdir(), "pi-usage-cfg-"));
try {
	const cfgPath = join(cfgDir, "models.json");
	writeFileSync(cfgPath, modelsJson);
	assert.deepEqual(await loadOpenKodoConfig(cfgPath, { OK_KEY: "ok_from_file" }), {
		baseUrl: "https://api.openkodo.ai/v1",
		apiKey: "ok_from_file",
	});
	assert.equal(await loadOpenKodoConfig(join(cfgDir, "missing.json")), null);
} finally {
	rmSync(cfgDir, { recursive: true, force: true });
}

// fetchOpenKodoUsage — URL, Bearer token y parseo; errores HTTP/JSON
const fetchCalls: Array<{
	url: string;
	headers?: Record<string, string>;
	signal?: AbortSignal;
}> = [];
const okFetch: FetchLike = async (url, init) => {
	fetchCalls.push({ url, headers: init?.headers, signal: init?.signal });
	return { ok: true, status: 200, text: async () => sampleBody };
};
const parsed = await fetchOpenKodoUsage(
	"ok_live_test",
	"https://api.openkodo.ai/api/plugin/usage",
	okFetch,
);
assert.equal(parsed.plan, "Pro");
assert.equal(fetchCalls.length, 1);
assert.equal(fetchCalls[0].url, "https://api.openkodo.ai/api/plugin/usage");
assert.equal(fetchCalls[0].headers?.Authorization, "Bearer ok_live_test");
assert.equal(fetchCalls[0].headers?.Accept, "application/json");
assert.ok(fetchCalls[0].signal instanceof AbortSignal);
await assert.rejects(
	() =>
		fetchOpenKodoUsage("k", "https://x", async () => ({
			ok: false,
			status: 401,
			text: async () => "",
		})),
	/HTTP 401/,
);
await assert.rejects(
	() =>
		fetchOpenKodoUsage("k", "https://x", async () => ({
			ok: true,
			status: 200,
			text: async () => "<html>",
		})),
	/inválida/,
);

// Command Code — endpoints derivados del baseUrl de models.json
assert.deepEqual(commandCodeEndpoints("https://api.commandcode.ai/provider/v1"), {
	credits: "https://api.commandcode.ai/v1/billing/credits",
	summary: "https://api.commandcode.ai/v1/usage/summary",
});
assert.deepEqual(commandCodeEndpoints("https://proxy.example/cc/provider/v1/"), {
	credits: "https://proxy.example/cc/v1/billing/credits",
	summary: "https://proxy.example/cc/v1/usage/summary",
});

const ccCreditsBody = JSON.stringify({
	credits: {
		belowThreshold: false,
		monthlyCredits: 68.933393035,
		purchasedCredits: 0,
		freeCredits: 0,
	},
	windowLimits: {
		limited: true,
		fiveHour: {
			used: 0.1624263984,
			cap: 14,
			exceeded: false,
			resetAt: 1798835655264,
		},
		weekly: {
			used: 0.5076380274,
			cap: 35,
			exceeded: false,
			resetAt: 1799339332460,
		},
	},
});
const ccSummaryBody = JSON.stringify({
	totalMonthlyCredits: 1.0391338786,
	totalCost: 1.0391338786,
	periodStart: "2026-12-22T21:57:07.000Z",
});

assert.deepEqual(parseCommandCodeConfig(
	JSON.stringify({
		providers: {
			commandcode: {
				baseUrl: "https://api.commandcode.ai/provider/v1",
				apiKey: "$CC_KEY",
			},
		},
	}),
	{ CC_KEY: "cc_live_env" },
), {
	baseUrl: "https://api.commandcode.ai/provider/v1",
	apiKey: "cc_live_env",
});
assert.equal(parseCommandCodeConfig("not json", {}), null);

const parsedCredits = parseCommandCodeCredits(ccCreditsBody);
assert.deepEqual(parsedCredits, {
	fiveHour: {
		used: 0.1624263984,
		cap: 14,
		resetAt: 1798835655264,
	},
	weekly: {
		used: 0.5076380274,
		cap: 35,
		resetAt: 1799339332460,
	},
	monthlyRemaining: 68.933393035,
});
assert.deepEqual(parseCommandCodeSummary(ccSummaryBody), {
	monthlyUsed: 1.0391338786,
	periodStart: "2026-12-22T21:57:07.000Z",
});
assert.equal(parseCommandCodeCredits("null"), null);
assert.equal(parseCommandCodeCredits("{}"), null);
assert.equal(parseCommandCodeSummary("not json"), null);

const ccActualUsage = buildCommandCodeUsage(parsedCredits!, {
	monthlyUsed: 1.0391338786,
	periodStart: null,
});
assert.ok(Math.abs(ccActualUsage.window5hPct - 1.16018856) < 1e-6);
assert.ok(Math.abs(ccActualUsage.window7dPct - 1.450394364) < 1e-6);
assert.ok(Math.abs(ccActualUsage.planUsedPct - 1.4850598148) < 1e-6);

const ccBuilt = buildCommandCodeUsage(
	{
		fiveHour: { used: 5, cap: 20, resetAt: 1000 },
		weekly: { used: 25, cap: 50, resetAt: null },
		monthlyRemaining: 75,
	},
	{ monthlyUsed: 25, periodStart: null },
);
assert.equal(ccBuilt.plan, "Command Code");
assert.equal(ccBuilt.window5hPct, 25);
assert.equal(ccBuilt.window7dPct, 50);
assert.equal(ccBuilt.planUsedPct, 25);
assert.equal(ccBuilt.resets5hAt, new Date(1000).toISOString());
assert.equal(ccBuilt.resets7dAt, null);
assert.equal(
	formatUsageStatus(ccBuilt),
	"Command Code · 5h ██░░░░░░ 25% · 7d ████░░░░ 50% · plan ██░░░░░░ 25%",
);

const ccFetchCalls: Array<{ url: string; headers?: Record<string, string> }> = [];
const ccFetch: FetchLike = async (url, init) => {
	ccFetchCalls.push({ url, headers: init?.headers });
	return {
		ok: true,
		status: 200,
		text: async () =>
			url.endsWith("/billing/credits") ? ccCreditsBody : ccSummaryBody,
	};
};
const ccFetched = await fetchCommandCodeUsage(
	"cc_live_test",
	"https://api.commandcode.ai/provider/v1",
	ccFetch,
);
assert.equal(ccFetched.plan, "Command Code");
assert.equal(ccFetchCalls.length, 2);
assert.deepEqual(
	ccFetchCalls.map((c) => c.url).sort(),
	[
		"https://api.commandcode.ai/v1/billing/credits",
		"https://api.commandcode.ai/v1/usage/summary",
	].sort(),
);
assert.ok(
	ccFetchCalls.every((c) => c.headers?.Authorization === "Bearer cc_live_test"),
);
await assert.rejects(
	() =>
		fetchCommandCodeUsage(
			"k",
			"https://api.commandcode.ai/provider/v1",
			async (url) => ({
				ok: !url.endsWith("/billing/credits"),
				status: url.endsWith("/billing/credits") ? 401 : 200,
				text: async () => ccSummaryBody,
			}),
		),
	/HTTP 401 \(credits\)/,
);
await assert.rejects(
	() =>
		fetchCommandCodeUsage(
			"k",
			"https://api.commandcode.ai/provider/v1",
			async (url) => ({
				ok: true,
				status: 200,
				text: async () => (url.endsWith("/billing/credits") ? "{}" : ccSummaryBody),
			}),
		),
	/credits inválida/,
);

// usageBar / color / formato
assert.equal(usageBar(0), "░░░░░░░░");
assert.equal(usageBar(100), "████████");
assert.equal(usageBar(50, 10), "█████░░░░░");
assert.equal(usageBar(150), "████████");
assert.equal(usageBar(-10), "░░░░░░░░");
assert.equal(usageBar(Number.NaN), "░░░░░░░░");
assert.equal(usagePctColor(0), "success");
assert.equal(usagePctColor(59.9), "success");
assert.equal(usagePctColor(60), "warning");
assert.equal(usagePctColor(84.9), "warning");
assert.equal(usagePctColor(85), "error");
assert.equal(
	formatUsageStatus(parseUsage(sampleBody)!),
	"Pro · 5h ██░░░░░░ 30% · 7d ██░░░░░░ 20% · plan ░░░░░░░░ 5%",
);
// hasta 2 decimales, sin ceros sobrantes
assert.equal(formatUsagePct(30), "30%");
assert.equal(formatUsagePct(1.16018856), "1.16%");
assert.equal(formatUsagePct(1.5), "1.5%");
assert.equal(formatUsagePct(0), "0%");
assert.equal(formatUsagePct(Number.NaN), "0%");

// delta de sesión: +% solo si sube, con el color de delta
const withDecimals = {
	...parseUsage(sampleBody)!,
	window5hPct: 31.234,
	window7dPct: 20.5,
	planUsedPct: 5.004,
};
const deltaStyle = {
	color: (pct: number, text: string) => `<${usagePctColor(pct)}>${text}`,
	dim: (text: string) => `[${text}]`,
	accent: (text: string) => `*${text}*`,
	delta: (text: string) => `{${text}}`,
};
assert.equal(
	formatUsageStatus(withDecimals, deltaStyle, {
		window5hPct: 30,
		window7dPct: 20.5,
		planUsedPct: 4.5,
	}),
	"*Pro*[ · ][5h] <success>██░░░░░░ <success>31.23% {+1.23%}[ · ][7d] <success>██░░░░░░ <success>20.5%[ · ][plan] <success>░░░░░░░░ <success>5% {+0.5%}",
);
assert.equal(
	formatUsageStatus(withDecimals, deltaStyle, {
		window5hPct: 40,
		window7dPct: 20.5,
		planUsedPct: 5.004,
	}),
	"*Pro*[ · ][5h] <success>██░░░░░░ <success>31.23%[ · ][7d] <success>██░░░░░░ <success>20.5%[ · ][plan] <success>░░░░░░░░ <success>5%",
);
// pct y delta redondeados igual: si lo visible no cambia, no hay +%
assert.equal(
	formatUsageStatus(
		{ ...parseUsage(sampleBody)!, window5hPct: 30.014 },
		deltaStyle,
		{ window5hPct: 30.006, window7dPct: 20, planUsedPct: 5 },
	),
	"*Pro*[ · ][5h] <success>██░░░░░░ <success>30.01%[ · ][7d] <success>██░░░░░░ <success>20%[ · ][plan] <success>░░░░░░░░ <success>5%",
);
// valor no finito no produce +Infinity%
assert.ok(
	!formatUsageStatus(
		{ ...parseUsage(sampleBody)!, window5hPct: Number.POSITIVE_INFINITY },
		deltaStyle,
		{ window5hPct: 10, window7dPct: 20, planUsedPct: 5 },
	).includes("Infinity"),
);

// baseline de sesión: se conserva mientras la ventana no resetee
const baseUsage = parseUsage(sampleBody)!;
const firstBaseline = updateUsageBaseline(null, baseUsage);
assert.deepEqual(firstBaseline, {
	window5hPct: 30,
	window7dPct: 20,
	planUsedPct: 5,
	resets5hAt: "2026-01-01T05:00:00Z",
	resets7dAt: "2026-01-08T00:00:00Z",
	periodEnd: "2026-02-01T00:00:00Z",
});
assert.equal(
	updateUsageBaseline(firstBaseline, { ...baseUsage, window5hPct: 35 })
		.window5hPct,
	30,
);
// reset de 5h (cambia resets_5h_at): re-ancla solo esa ventana
const after5hReset = updateUsageBaseline(firstBaseline, {
	...baseUsage,
	window5hPct: 12,
	resets5hAt: "2026-01-01T10:00:00Z",
});
assert.equal(after5hReset.window5hPct, 12);
assert.equal(after5hReset.window7dPct, 20);
// reset sin marca (plan de Command Code): re-ancla al bajar el %
assert.equal(
	updateUsageBaseline(firstBaseline, { ...baseUsage, planUsedPct: 0 })
		.planUsedPct,
	0,
);
assert.equal(
	formatUsageStatus(
		{ ...parseUsage(sampleBody)!, plan: "" },
		{
			color: (pct, text) => `<${usagePctColor(pct)}>${text}`,
			dim: (text) => `[${text}]`,
			accent: (text) => `*${text}*`,
		},
	),
	"[5h] <success>██░░░░░░ <success>30%[ · ][7d] <success>██░░░░░░ <success>20%[ · ][plan] <success>░░░░░░░░ <success>5%", 
);

// statuses del footer: usage en línea propia al final, debajo de tiempos/estadísticas
assert.deepEqual(
	extensionStatusLines([
		["usage", "Pro · 5h ░░░░░░░░ 2%"],
		["exec-time", "⏱ ttft 0.8s"],
	]),
	["⏱ ttft 0.8s", "Pro · 5h ░░░░░░░░ 2%"],
);
assert.deepEqual(extensionStatusLines([["usage", "bar"]]), ["bar"]);
assert.deepEqual(extensionStatusLines([["exec-time", "time"]]), ["time"]);
assert.deepEqual(extensionStatusLines([]), []);
assert.deepEqual(
	extensionStatusLines([["exec-time", "a\n b"], ["usage", "u\t v "]]),
	["a b", "u v"],
);

// wiring de la extensión — pi/ctx falsos, fetch falso, models.json temporal
const wiringDir = mkdtempSync(join(tmpdir(), "pi-usage-wiring-"));
const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
const originalFetch = globalThis.fetch;
try {
	writeFileSync(
		join(wiringDir, "models.json"),
		JSON.stringify({
			providers: {
				openkodo: {
					baseUrl: "https://api.openkodo.ai/v1",
					apiKey: "ok_live_wiring",
				},
				commandcode: {
					baseUrl: "https://api.commandcode.ai/provider/v1",
					apiKey: "cc_live_wiring",
				},
			},
		}),
	);
	process.env.PI_CODING_AGENT_DIR = wiringDir;

	const calls: Array<{ url: string; auth?: string }> = [];
	let failNext = false;
	let openkodoBody = sampleBody;
	globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
		const target = String(url);
		const headers = (init?.headers ?? {}) as Record<string, string>;
		calls.push({ url: target, auth: headers.Authorization });
		if (failNext)
			return { ok: false, status: 401, text: async () => "" };
		if (target.endsWith("/billing/credits"))
			return { ok: true, status: 200, text: async () => ccCreditsBody };
		if (target.endsWith("/usage/summary"))
			return { ok: true, status: 200, text: async () => ccSummaryBody };
		return { ok: true, status: 200, text: async () => openkodoBody };
	}) as typeof fetch;

	const handlers: Record<string, Array<(event: any, ctx: any) => any>> = {};
	usageExtension({
		on: (name: string, fn: (event: any, ctx: any) => any) => {
			(handlers[name] ??= []).push(fn);
		},
	} as never);
	assert.deepEqual(Object.keys(handlers).sort(), [
		"model_select",
		"session_shutdown",
		"session_start",
	]);

	const statuses: Array<[string, string | undefined]> = [];
	const ctx = {
		model: { provider: "openkodo", baseUrl: "https://api.openkodo.ai/v1" },
		ui: {
			theme: { fg: (_color: string, text: string) => text },
			setStatus: (key: string, text: string | undefined) =>
				statuses.push([key, text]),
		},
	};
	const fire = (name: string, event: Record<string, unknown>, c: any = ctx) =>
		handlers[name][0](event, c);
	const waitFor = async (pred: () => boolean) => {
		for (let i = 0; i < 100 && !pred(); i++)
			await new Promise((r) => setTimeout(r, 5));
	};
	const latestUsage = () => {
		for (let i = statuses.length - 1; i >= 0; i--) {
			const [key, text] = statuses[i];
			if (key === "usage") return text;
		}
		return undefined;
	};

	try {
		// proveedor no soportado: no consulta y limpia el status
		fire("session_start", {}, {
			...ctx,
			model: { provider: "llamacpp" },
		});
		await new Promise((r) => setTimeout(r, 10));
		assert.equal(calls.length, 0);
		assert.deepEqual(statuses.at(-1), ["usage", undefined]);

		// openkodo: fetch al endpoint derivado con Bearer y pinta las barras
		fire("model_select", { model: { provider: "openkodo" } });
		await waitFor(() => latestUsage()?.includes("Pro") === true);
		assert.equal(calls.length, 1);
		assert.equal(calls[0].url, "https://api.openkodo.ai/api/plugin/usage");
		assert.equal(calls[0].auth, "Bearer ok_live_wiring");
		const rendered = latestUsage() ?? "";
		assert.match(rendered, /Pro/);
		assert.match(rendered, /5h ██░░░░░░ 30%/);
		assert.match(rendered, /7d ██░░░░░░ 20%/);
		assert.match(rendered, /plan ░░░░░░░░ 5%/);

		// misma sesión y proveedor: muestra el aumento respecto de la primera consulta
		openkodoBody = JSON.stringify({
			plan: "Pro",
			plan_used_pct: 5.25,
			window_5h_used_pct: 35.5,
			window_7d_used_pct: 20,
		});
		fire("model_select", { model: { provider: "openkodo" } });
		await waitFor(() => latestUsage()?.includes("+5.5%") === true);
		assert.match(latestUsage() ?? "", /5h ███░░░░░ 35\.5% \+5\.5%/);
		assert.match(latestUsage() ?? "", /7d ██░░░░░░ 20%/);
		assert.match(latestUsage() ?? "", /plan ░░░░░░░░ 5\.25% \+0\.25%/);
		assert.equal(calls.length, 2);

		// error HTTP: status de aviso, sin romper la UI
		failNext = true;
		fire("model_select", { model: { provider: "openkodo" } });
		await waitFor(() => latestUsage()?.includes("!") === true);
		assert.match(latestUsage() ?? "", /usage openkodo ! HTTP 401/);
		assert.equal(calls.length, 3);

		// recuperarse del error conserva el baseline de la sesión
		failNext = false;
		fire("model_select", { model: { provider: "openkodo" } });
		await waitFor(() => latestUsage()?.includes("+5.5%") === true);
		assert.match(latestUsage() ?? "", /5h ███░░░░░ 35\.5% \+5\.5%/);
		assert.equal(calls.length, 4);

		// cambiar a otro proveedor limpia status y no vuelve a consultar
		fire("model_select", { model: { provider: "llamacpp" } });
		assert.deepEqual(statuses.at(-1), ["usage", undefined]);
		await new Promise((r) => setTimeout(r, 10));
		assert.equal(calls.length, 4);

		// commandcode: consulta credits + summary y pinta sus propias barras
		failNext = false;
		const beforeCc = calls.length;
		fire("model_select", { model: { provider: "commandcode" } });
		await waitFor(() => latestUsage()?.includes("Command Code") === true);
		assert.equal(
			latestUsage(),
			"Command Code · 5h ░░░░░░░░ 1.16% · 7d ░░░░░░░░ 1.45% · plan ░░░░░░░░ 1.49%",
		);
		assert.equal(calls.length, beforeCc + 2);
		const ccCalls = calls.slice(beforeCc);
		assert.deepEqual(
			ccCalls.map((c) => c.url).sort(),
			[
				"https://api.commandcode.ai/v1/billing/credits",
				"https://api.commandcode.ai/v1/usage/summary",
			].sort(),
		);
		assert.ok(
			ccCalls.every((c) => c.auth === "Bearer cc_live_wiring"),
		);

		// volver a otro proveedor limpia el status de commandcode
		fire("model_select", { model: { provider: "llamacpp" } });
		assert.deepEqual(statuses.at(-1), ["usage", undefined]);

		// volver a openkodo arranca baseline nuevo: sin delta viejo
		openkodoBody = JSON.stringify({
			plan: "Pro",
			plan_used_pct: 6,
			window_5h_used_pct: 40,
			window_7d_used_pct: 21,
		});
		fire("model_select", { model: { provider: "openkodo" } });
		await waitFor(() => latestUsage()?.includes("Pro") === true);
		assert.equal(
			latestUsage(),
			"Pro · 5h ███░░░░░ 40% · 7d ██░░░░░░ 21% · plan ░░░░░░░░ 6%",
		);
	} finally {
		fire("session_shutdown", {});
	}
} finally {
	if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
	globalThis.fetch = originalFetch;
	rmSync(wiringDir, { recursive: true, force: true });
}

console.log("usage: all checks passed");
