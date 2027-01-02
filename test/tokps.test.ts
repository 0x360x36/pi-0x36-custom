import {
	accumulateActiveMs,
	cacheHitColor,
	estimateTokPerSec,
	sessionAverage,
	tokensFromChars,
	truncateToWidth,
	visibleWidth,
} from "../extensions/tok-per-second.ts";
import tokPerSecExtension from "../extensions/tok-per-second.ts";
import assert from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 1s window, 400 chars ≈ 100 tokens
assert.equal(estimateTokPerSec(400, 1000), 100);
// 2s window, 800 chars ≈ 200 tokens
assert.equal(estimateTokPerSec(800, 2000), 100);
// no elapsed time yet → 0, never NaN/Infinity
assert.equal(estimateTokPerSec(0, 0), 0);
assert.equal(estimateTokPerSec(100, 0), 0);

assert.equal(tokensFromChars(400), 100);
assert.equal(tokensFromChars(0), 0);

// session average: 50 tokens + 100 streaming tokens, over 2s + 1s
assert.equal(sessionAverage(50, 2000, 100, 1000), 50);
assert.equal(sessionAverage(100, 2000, 100, 0), 200 / 2);
// nothing streamed yet → 0
assert.equal(sessionAverage(0, 0, 0, 0), 0);

// elapsed activo: gaps continuos suman, el hueco por tool execution no
assert.equal(accumulateActiveMs(0, 50), 50);
assert.equal(accumulateActiveMs(1000, 300), 1300);
assert.equal(accumulateActiveMs(1000, 600), 1600);
assert.equal(accumulateActiveMs(1000, 601), 1000); // gap > IDLE_GAP_MS = tool corriendo
assert.equal(accumulateActiveMs(1000, 30_000), 1000); // tool de 30s no diluye el tok/s
// 400 tokens en 4s activos + 60s de tool → 100 tok/s, no 6.7
assert.equal(estimateTokPerSec(1600, accumulateActiveMs(4000, 60_000)), 100);

// un tick de red (<600ms) sigue siendo generación; un silencio de 1s no
assert.equal(accumulateActiveMs(1000, 599), 1599);
assert.equal(accumulateActiveMs(1000, 1000), 1000);
// niveles del cache hit: más alto es mejor (espejo de usagePctColor 85/60)
assert.equal(cacheHitColor(99.2), "success");
assert.equal(cacheHitColor(85), "success");
assert.equal(cacheHitColor(84.9), "warning");
assert.equal(cacheHitColor(60), "warning");
assert.equal(cacheHitColor(59.9), "error");

// ancho visible: banderas/emoji y truncado por code point (sin romper surrogates)
assert.equal(visibleWidth("🇨🇱 198.51.100.9"), 15);
assert.equal(truncateToWidth("a📦b", 2, ""), "a");
assert.equal(truncateToWidth("a📦b", 3, ""), "a📦");
assert.equal(truncateToWidth("abcdef", 4), "a...");

// wiring del footer: avg de sesión sin doble conteo, entries "usage" y ancho
const handlers: Record<string, Array<(event: any, ctx: any) => any>> = {};
tokPerSecExtension({
	on: (name: string, fn: (event: any, ctx: any) => any) => {
		(handlers[name] ??= []).push(fn);
	},
} as never);
const cwd = mkdtempSync(join(tmpdir(), "pi-tokps-"));
const originalNow = performance.now;
const originalFetch = globalThis.fetch;
let footerFactory: any = null;
let now = 0;
try {
	performance.now = () => now;
	globalThis.fetch = (async () => ({
		ok: true,
		status: 200,
		text: async () =>
			JSON.stringify({ success: true, ip: "198.51.100.9", country_code: "CL" }),
	})) as typeof fetch;
	const entries: any[] = [];
	let getEntriesCalls = 0;
	const fgCalls: Array<[string, string]> = [];
	const theme = {
		fg: (c: string, text: string) => {
			fgCalls.push([c, text]);
			return text;
		},
	};
	let ctxPct = 0;
	const ctx = {
		cwd,
		model: { id: "test-model", provider: "test", contextWindow: 1000 },
		getContextUsage: () => ({ tokens: 0, contextWindow: 1000, percent: ctxPct }),
		sessionManager: {
			getSessionName: () => undefined,
			getEntries: () => {
				getEntriesCalls++;
				return entries;
			},
			getEntryCount: () => entries.length,
			getSessionId: () => "s1",
			getLeafId: () => "l1",
			getCwd: () => cwd,
		},
		ui: {
			theme,
			setFooter: (fn: any) => {
				footerFactory = fn;
			},
			setStatus: () => {},
		},
	};
	const fire = (name: string, event: Record<string, unknown> = {}) =>
		handlers[name][0](event, ctx);
	fire("session_start");
	const footerData = {
		onBranchChange: () => () => {},
		getGitBranch: () => null,
		getAvailableProviderCount: () => 1,
		getExtensionStatuses: () => new Map(),
	};
	const component = footerFactory({ requestRender: () => {} }, theme, footerData);
	const render = (width = 60) => component.render(width) as string[];

	// las entries type "usage" (p.ej. cache warming) suman a tokens/costo
	entries.push({
		type: "usage",
		usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, cost: { total: 0.5 } },
	});
	let lines = render();
	assert.ok(lines[1].includes("↑100"));
	assert.ok(lines[1].includes("$0.500"));
	const callsAfterFirstRender = getEntriesCalls;
	render();
	assert.equal(getEntriesCalls, callsAfterFirstRender); // cache hit: no re-scan
	entries.push({
		type: "usage",
		usage: { input: 50, output: 10, cacheRead: 0, cacheWrite: 0, cost: { total: 0.25 } },
	});
	lines = render();
	assert.ok(lines[1].includes("↑150"));
	assert.ok(lines[1].includes("$0.750"));

	// niveles: contexto (verde <60, amarillo 60-85, rojo >=85) y CH al revés
	assert.ok(fgCalls.some(([c, t]) => c === "success" && t === "0.0%/1.0k"));
	ctxPct = 75;
	render();
	assert.ok(fgCalls.some(([c, t]) => c === "warning" && t === "75.0%/1.0k"));
	ctxPct = 95;
	render();
	assert.ok(fgCalls.some(([c, t]) => c === "error" && t === "95.0%/1.0k"));
	entries.push({
		type: "message",
		message: {
			role: "assistant",
			usage: { input: 5, output: 1, cacheRead: 95, cacheWrite: 0, cost: { total: 0 } },
		},
	});
	render();
	assert.ok(fgCalls.some(([c, t]) => c === "success" && t === "CH95.0%"));

	// turno 1: 100 tok/s durante 1s; turno 2: 1000 tok/s durante 1s
	now = 0;
	fire("turn_start");
	now = 500;
	fire("message_update", { assistantMessageEvent: { type: "text_delta", delta: "a".repeat(200) } });
	now = 1000;
	fire("message_update", { assistantMessageEvent: { type: "text_delta", delta: "a".repeat(200) } });
	fire("turn_end");
	now = 1000;
	fire("turn_start");
	now = 1500;
	fire("message_update", { assistantMessageEvent: { type: "text_delta", delta: "a".repeat(2000) } });
	now = 2000;
	fire("message_update", { assistantMessageEvent: { type: "text_delta", delta: "a".repeat(2000) } });
	fire("turn_end");
	lines = render();
	assert.ok(lines.some((l) => l.includes("avg ") && l.includes("550.0")), lines.join("\n"));
	assert.ok(!lines.some((l) => l.includes("700.0")));
	for (const line of lines) assert.ok(visibleWidth(line) <= 60, line);
} finally {
	handlers["session_shutdown"]?.[0]?.({}, null);
	performance.now = originalNow;
	globalThis.fetch = originalFetch;
	rmSync(cwd, { recursive: true, force: true });
}

console.log("tokps: all checks passed");