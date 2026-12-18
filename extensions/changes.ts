/**
 * changes — cambios por líneas de los archivos modificados en la sesión.
 *
 * Comando /diff: guarda el contenido original de cada archivo la primera
 * vez que una tool edit/write lo toca y, al ejecutar el comando, compara ese
 * baseline contra el contenido actual (+N -M por archivo y total).
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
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

	pi.on("session_start", (_event, ctx) => {
		baselines.clear();
		ctx.ui.setWidget("diff", undefined);
	});

	pi.on("session_shutdown", (_event, ctx) => {
		baselines.clear();
		ctx.ui.setWidget("diff", undefined);
	});

	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "edit" && event.toolName !== "write") return;
		const filePath = resolve(ctx.cwd, event.input.path);
		if (baselines.has(filePath)) return;
		const original = await readOrNull(filePath);
		if (!baselines.has(filePath)) baselines.set(filePath, original);
	});

	pi.registerCommand("diff", {
		description: "Archivos modificados en la sesión y sus líneas añadidas/eliminadas (+N -M)",
		handler: async (_args, ctx) => {
			const entries: ChangeEntry[] = [];
			for (const [path, before] of baselines) {
				const stats = diffLineStats(before, await readOrNull(path));
				if (stats.additions > 0 || stats.deletions > 0) {
					entries.push({ path, ...stats });
				}
			}
			const report = formatChangesReport(entries, ctx.cwd, (color, text) => ctx.ui.theme.fg(color, text));
			ctx.ui.setWidget("diff", report.split("\n"));
		},
	});
}
