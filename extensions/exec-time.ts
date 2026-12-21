/**
 * exec-time — tiempos de ejecución en la última línea del footer de pi.
 *
 * Acumulado por sesión y en vivo mientras corre:
 *   ttft  → time-to-first-token: turn_start → primer delta del asistente (último turno)
 *   ttft (avg) → promedio de ttft de los turnos de la sesión
 *   answ  → espera del proveedor + streaming (turn_start → assistant message_end)
 *   tools → ejecución de herramientas (durationMs; tools en paralelo se suman)
 *   total → runs del agente (agent_start → agent_end), incluye overhead de pi
 *
 * Se publica con ctx.ui.setStatus("exec-time", …). El footer de tok-per-second
 * pinta los statuses de extensiones como última línea (igual que el footer nativo).
 */

import type {
	ExtensionAPI,
	ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
	ExecTimer,
	formatDuration,
	TICK_MS,
	TIMING_STATUS_KEY,
} from "./lib/exec-time.ts";

export default function (pi: ExtensionAPI) {
	const timer = new ExecTimer();
	let liveCtx: ExtensionContext | null = null;
	let tick: ReturnType<typeof setInterval> | null = null;

	const render = () => {
		if (!liveCtx) return;
		const s = timer.snapshot(performance.now());
		const theme = liveCtx.ui.theme;
		liveCtx.ui.setStatus(
			TIMING_STATUS_KEY,
			`${theme.fg("dim", "⏱ ttft ")}${theme.fg("border", formatDuration(s.ttftMs))}` +
				`${theme.fg("dim", "  ttft (avg) ")}${theme.fg("border", formatDuration(s.ttftAvgMs))}` +
				`${theme.fg("dim", "  answ ")}${theme.fg("accent", formatDuration(s.respMs))}` +
				`${theme.fg("dim", "  tools ")}${theme.fg("warning", formatDuration(s.toolsMs))}` +
				`${theme.fg("dim", "  total ")}${theme.fg("success", formatDuration(s.totalMs))}`,
		);
	};

	const stopTick = () => {
		if (tick) clearInterval(tick);
		tick = null;
	};

	const startTick = () => {
		if (tick) return;
		tick = setInterval(() => {
			if (!timer.active()) {
				stopTick();
				render();
				return;
			}
			render();
		}, TICK_MS);
	};

	pi.on("session_start", (_e, ctx) => {
		stopTick();
		timer.reset();
		liveCtx = ctx;
		render();
	});

	// sin esto el setInterval sobrevive al /reload y el liveCtx viejo queda stale
	pi.on("session_shutdown", () => {
		stopTick();
		liveCtx = null;
	});

	pi.on("agent_start", () => {
		timer.startRun(performance.now());
		startTick();
		render();
	});

	pi.on("agent_end", () => {
		const now = performance.now();
		timer.endResponse(now); // por si el run cortó sin message_end del asistente
		timer.endRun(now);
		stopTick();
		render();
	});

	pi.on("turn_start", () => {
		timer.startTurn(performance.now());
		render();
	});

	pi.on("message_update", (event) => {
		const ev = event.assistantMessageEvent;
		if (
			ev.type !== "text_delta" &&
			ev.type !== "thinking_delta" &&
			ev.type !== "toolcall_delta"
		)
			return;
		if (timer.firstToken(performance.now())) render();
	});

	pi.on("message_end", (event) => {
		if (event.message.role !== "assistant") return;
		timer.endResponse(performance.now());
		render();
	});

	pi.on("turn_end", () => {
		// fallback: turno que no emitió message_end del asistente
		timer.endResponse(performance.now());
	});

	pi.on("tool_execution_start", (event) => {
		timer.startTool(event.toolCallId, performance.now());
		render();
	});

	pi.on("tool_execution_end", (event) => {
		timer.endTool(event.toolCallId, event.durationMs, performance.now());
		render();
	});
}
