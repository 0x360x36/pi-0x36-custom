/**
 * exec-time — helpers puros: formato de duración + máquina de estados de
 * tiempos (ttft / respuesta del modelo / tools / total del run). Testeable con
 * timestamps inyectados, sin timers reales.
 *
 * El render vive en extensions/exec-time.ts (ctx.ui.setStatus); el footer de
 * tok-per-second pinta los statuses de extensiones en la última línea.
 */

export const TICK_MS = 200;
export const TIMING_STATUS_KEY = "exec-time";

export interface TimingSnapshot {
	ttftMs: number;
	ttftAvgMs: number;
	respMs: number;
	toolsMs: number;
	totalMs: number;
	turns: number;
	toolCalls: number;
}

export function formatDuration(ms: number): string {
	if (!Number.isFinite(ms) || ms <= 0) return "0.0s";
	if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
	if (ms < 3_600_000) {
		const sec = Math.floor(ms / 1000);
		return `${Math.floor(sec / 60)}m${String(sec % 60).padStart(2, "0")}s`;
	}
	const min = Math.floor(ms / 60_000);
	return `${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}m`;
}

export class ExecTimer {
	cumResp = 0;
	cumTools = 0;
	cumTotal = 0;
	ttft = 0;
	cumTtft = 0;
	ttftCount = 0;
	respStart: number | null = null;
	ttftStart: number | null = null;
	runStart: number | null = null;
	inFlightTools = new Map<string, number>();
	turns = 0;
	toolCalls = 0;

	reset(): void {
		this.cumResp = 0;
		this.cumTools = 0;
		this.cumTotal = 0;
		this.ttft = 0;
		this.cumTtft = 0;
		this.ttftCount = 0;
		this.respStart = null;
		this.ttftStart = null;
		this.runStart = null;
		this.inFlightTools.clear();
		this.turns = 0;
		this.toolCalls = 0;
	}

	// run = agent_start → agent_end (incluye respuesta + tools + overhead de pi)
	startRun(now: number): void {
		this.runStart ??= now;
	}

	endRun(now: number): void {
		if (this.runStart === null) return;
		this.cumTotal += Math.max(0, now - this.runStart);
		this.runStart = null;
	}

	// respuesta = turn_start → assistant message_end (espera del proveedor + streaming)
	startTurn(now: number): void {
		if (this.respStart !== null) this.endResponse(now);
		this.respStart = now;
		this.ttftStart = now;
		this.turns++;
	}

	// primer delta del asistente → ttft = turn_start → primer token; false si ya llegó
	firstToken(now: number): boolean {
		if (this.ttftStart === null) return false;
		this.ttft = Math.max(0, now - this.ttftStart);
		this.cumTtft += this.ttft;
		this.ttftCount++;
		this.ttftStart = null;
		return true;
	}

	endResponse(now: number): void {
		if (this.respStart === null) return;
		this.cumResp += Math.max(0, now - this.respStart);
		this.respStart = null;
		this.ttftStart = null;
	}

	startTool(id: string, now: number): void {
		this.inFlightTools.set(id, now);
	}

	// durationMs de pi es la fuente fiable; now - start es el fallback
	endTool(id: string, durationMs: number | undefined, now: number): void {
		const started = this.inFlightTools.get(id);
		this.inFlightTools.delete(id);
		if (durationMs !== undefined) this.cumTools += Math.max(0, durationMs);
		else if (started !== undefined) this.cumTools += Math.max(0, now - started);
		this.toolCalls++;
	}

	active(): boolean {
		return (
			this.respStart !== null ||
			this.runStart !== null ||
			this.inFlightTools.size > 0
		);
	}

	snapshot(now: number): TimingSnapshot {
		let toolsMs = this.cumTools;
		for (const started of this.inFlightTools.values()) {
			toolsMs += Math.max(0, now - started);
		}
		return {
			ttftMs:
				this.ttftStart !== null
					? Math.max(0, now - this.ttftStart)
					: this.ttft,
			ttftAvgMs: this.ttftCount > 0 ? this.cumTtft / this.ttftCount : 0,
			respMs:
				this.cumResp +
				(this.respStart !== null ? Math.max(0, now - this.respStart) : 0),
			toolsMs,
			totalMs:
				this.cumTotal +
				(this.runStart !== null ? Math.max(0, now - this.runStart) : 0),
			turns: this.turns,
			toolCalls: this.toolCalls,
		};
	}
}
