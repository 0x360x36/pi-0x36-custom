import assert from "node:assert";
import { ExecTimer, formatDuration } from "../extensions/lib/exec-time.ts";

// formatDuration — segundos con decimal, luego m/s, luego h/m
assert.equal(formatDuration(0), "0.0s");
assert.equal(formatDuration(-5), "0.0s");
assert.equal(formatDuration(NaN), "0.0s");
assert.equal(formatDuration(999), "1.0s");
assert.equal(formatDuration(12_340), "12.3s");
assert.equal(formatDuration(59_900), "59.9s");
assert.equal(formatDuration(60_000), "1m00s");
assert.equal(formatDuration(61_500), "1m01s");
assert.equal(formatDuration(3_600_000), "1h00m");
assert.equal(formatDuration(3_723_000), "1h02m");

// ExecTimer — ttft = turn_start→first delta, answ = turn_start→message_end,
// tools = durationMs, total = run
const t = new ExecTimer();
t.startRun(1_000);
t.startTurn(1_100);
assert.equal(t.firstToken(1_500), true); // ttft 0.4s
assert.equal(t.firstToken(1_600), false); // solo el primer delta cuenta
t.endResponse(3_600); // 2.5s de respuesta
t.startTool("a", 3_700);
t.startTool("b", 4_000);
t.endTool("a", 1_500, 5_200); // durationMs de pi manda
t.endTool("b", undefined, 5_000); // fallback now - start = 1s
t.startTurn(6_000);
assert.equal(t.firstToken(6_250), true); // ttft 0.25s (queda el último)
t.endResponse(7_000); // 1s
t.endRun(8_000); // total 7s
assert.equal(t.active(), false);
assert.deepEqual(t.snapshot(99_000), {
	ttftMs: 250,
	ttftAvgMs: 325, // (400 + 250) / 2
	respMs: 3_500,
	toolsMs: 2_500,
	totalMs: 7_000,
});

// en vivo: respuesta/tool/run en vuelo suman now - start en el snapshot
const live = new ExecTimer();
live.startRun(0);
live.startTurn(100);
live.startTool("x", 200);
assert.deepEqual(live.snapshot(1_100), {
	ttftMs: 1_000, // aún esperando el primer token: now - turn_start
	ttftAvgMs: 0, // sin primer token aún no hay promedio
	respMs: 1_000,
	toolsMs: 900,
	totalMs: 1_100,
});
assert.equal(live.active(), true);
live.firstToken(600);
live.endTool("x", 100, 1_200);
live.endResponse(1_200);
live.endRun(1_300);
assert.equal(live.active(), false);
assert.deepEqual(live.snapshot(9_999), {
	ttftMs: 500,
	ttftAvgMs: 500,
	respMs: 1_100,
	toolsMs: 100,
	totalMs: 1_300,
});

// turn_start sin message_end previo cierra la respuesta anterior (no la deja colgada)
const cut = new ExecTimer();
cut.startTurn(0);
cut.startTurn(400);
cut.endResponse(900);
assert.equal(cut.snapshot(1_000).respMs, 900);
assert.equal(cut.snapshot(1_000).ttftMs, 0); // sin primer token no hay ttft
assert.equal(cut.snapshot(1_000).ttftAvgMs, 0); // ni promedio

// turno sin primer token no deja el ttft del turno anterior
const stale = new ExecTimer();
stale.startRun(0);
stale.startTurn(100);
stale.firstToken(600); // ttft 500
stale.endResponse(700);
stale.startTurn(800);
stale.endResponse(900);
assert.equal(stale.snapshot(1_000).ttftMs, 0);
assert.equal(stale.snapshot(1_000).ttftAvgMs, 500);

// reset limpia todo
cut.reset();
assert.deepEqual(cut.snapshot(500), {
	ttftMs: 0,
	ttftAvgMs: 0,
	respMs: 0,
	toolsMs: 0,
	totalMs: 0,
});
assert.equal(cut.active(), false);

// wiring de la extensión — pi/ctx falsos, sin TUI real
const { default: execTime } = await import("../extensions/exec-time.ts");
const handlers: Record<string, Array<(event: any, ctx: any) => any>> = {};
execTime({
	on: (name: string, fn: (event: any, ctx: any) => any) => {
		(handlers[name] ??= []).push(fn);
	},
} as never);
assert.deepEqual(Object.keys(handlers).sort(), [
	"agent_end",
	"agent_start",
	"message_end",
	"message_update",
	"session_shutdown",
	"session_start",
	"tool_execution_end",
	"tool_execution_start",
	"turn_end",
	"turn_start",
]);

const statuses: Array<[string, string | undefined]> = [];
const ctx = {
	ui: {
		theme: { fg: (_color: string, text: string) => text },
		setStatus: (key: string, text: string | undefined) => statuses.push([key, text]),
	},
};
const fire = (name: string, event: Record<string, unknown> = {}) =>
	handlers[name][0](event, ctx);

fire("session_start", {}, ctx);
assert.equal(statuses.at(-1)?.[0], "exec-time");
assert.match(statuses.at(-1)?.[1] ?? "", /ttft 0\.0s\s+ttft \(avg\) 0\.0s\s+answ 0\.0s\s+tools 0\.0s\s+total 0\.0s/);

fire("agent_start");
fire("turn_start");
fire("message_end", { message: { role: "user" } }); // no cierra la respuesta
fire("message_update", { assistantMessageEvent: { type: "text_delta", delta: "hola" } });
fire("message_end", { message: { role: "assistant" } });
fire("tool_execution_start", { toolCallId: "1", toolName: "bash", args: {} });
fire("tool_execution_end", {
	toolCallId: "1",
	toolName: "bash",
	result: null,
	isError: false,
	durationMs: 1_500,
});
fire("turn_end");
fire("agent_end");
assert.match(statuses.at(-1)?.[1] ?? "", /ttft \d+\.\ds\s+ttft \(avg\) \d+\.\ds\s+answ \d+\.\ds\s+tools 1\.5s\s+total \d+\.\ds/);

// un prompt nuevo no resetea los acumulados (solo session_start)
fire("agent_start");
fire("agent_end");
assert.match(statuses.at(-1)?.[1] ?? "", /tools 1\.5s/);

fire("session_shutdown", {}, ctx);
fire("session_start", {}, ctx);
assert.match(statuses.at(-1)?.[1] ?? "", /ttft 0\.0s\s+ttft \(avg\) 0\.0s\s+answ 0\.0s\s+tools 0\.0s\s+total 0\.0s/);
fire("session_shutdown", {}, ctx);

console.log("exec-time: all checks passed");
