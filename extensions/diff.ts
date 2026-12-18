/**
 * diff — cambios por líneas de todo el repositorio (no solo de la sesión).
 *
 * Comando /diff: muestra u oculta el widget con los archivos modificados en
 * el repo respecto a HEAD (staged + unstaged + untracked), +N -M por archivo
 * y total. Mientras está visible se refresca tras cada tool exitosa.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { realpath } from "node:fs/promises";
import { collectRepoChanges, formatChangesReport } from "./lib/diff.ts";

export default function (pi: ExtensionAPI) {
	let visible = false;
	let renderVersion = 0;

	const render = async (ctx: ExtensionContext) => {
		if (!visible) return;
		const version = ++renderVersion;
		const cwd = await realpath(ctx.cwd).catch(() => ctx.cwd);
		const entries = await collectRepoChanges(cwd);
		if (!visible || version !== renderVersion) return;
		const report = formatChangesReport(entries, cwd, (color, text) =>
			ctx.ui.theme.fg(color, text),
		);
		ctx.ui.setWidget("diff", report.split("\n"));
	};

	pi.on("session_start", (_event, ctx) => {
		visible = false;
		renderVersion++;
		ctx.ui.setWidget("diff", undefined);
	});

	pi.on("session_shutdown", (_event, ctx) => {
		visible = false;
		renderVersion++;
		ctx.ui.setWidget("diff", undefined);
	});

	pi.on("tool_result", async (event, ctx) => {
		if (!visible || event.isError) return;
		await render(ctx);
	});

	pi.registerCommand("diff", {
		description:
			"Muestra u oculta los cambios del repositorio (git vs HEAD) y sus líneas añadidas/eliminadas (+N -M)",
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
