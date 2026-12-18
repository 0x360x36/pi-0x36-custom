/**
 * changes — cambios por líneas de los archivos modificados en la sesión.
 *
 * Comando /diff: guarda el contenido original de cada archivo la primera
 * vez que una tool edit/write lo toca y muestra u oculta el widget con el
 * baseline contra el contenido actual (+N -M por archivo y total). Mientras
 * está visible se refresca solo tras cada edit/write exitoso.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { diffLineStats, formatChangesReport, type ChangeEntry } from "./lib/changes.ts";

async function readOrNull(path: string): Promise<string | null> {
	try {
		return await readFile(path, "utf8");
	} catch {
		return null;
	}
}

export default function (pi: ExtensionAPI) {
	const baselines = new Map<string, string | null>();
	let visible = false;
	let renderVersion = 0;

	const render = async (ctx: ExtensionContext) => {
		if (!visible) return;
		const version = ++renderVersion;
		const entries: ChangeEntry[] = [];
		for (const [path, before] of baselines) {
			const stats = diffLineStats(before, await readOrNull(path));
			if (stats.additions > 0 || stats.deletions > 0) {
				entries.push({ path, ...stats });
			}
		}
		if (!visible || version !== renderVersion) return;
		const report = formatChangesReport(entries, ctx.cwd, (color, text) => ctx.ui.theme.fg(color, text));
		ctx.ui.setWidget("diff", report.split("\n"));
	};

	pi.on("session_start", (_event, ctx) => {
		baselines.clear();
		visible = false;
		renderVersion++;
		ctx.ui.setWidget("diff", undefined);
	});

	pi.on("session_shutdown", (_event, ctx) => {
		baselines.clear();
		visible = false;
		renderVersion++;
		ctx.ui.setWidget("diff", undefined);
	});

	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "edit" && event.toolName !== "write") return;
		const filePath = resolve(ctx.cwd, event.input.path);
		if (baselines.has(filePath)) return;
		const original = await readOrNull(filePath);
		if (!baselines.has(filePath)) baselines.set(filePath, original);
	});

	pi.on("tool_result", async (event, ctx) => {
		if (!visible || event.isError) return;
		if (event.toolName !== "edit" && event.toolName !== "write") return;
		await render(ctx);
	});

	pi.registerCommand("diff", {
		description: "Muestra u oculta los archivos modificados en la sesión y sus líneas añadidas/eliminadas (+N -M)",
		handler: async (_args, ctx) => {
			if (visible) {
				visible = false;
				renderVersion++;
				ctx.ui.setWidget("diff", undefined);
				return;
			}
			visible = true;
			await render(ctx);
		},
	});
}
