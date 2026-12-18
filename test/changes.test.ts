import assert from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { diffLineStats, formatChangesReport } from "../extensions/lib/changes.ts";

// diffLineStats — neto de líneas entre baseline y contenido actual
assert.deepEqual(diffLineStats(null, null), { additions: 0, deletions: 0 });
assert.deepEqual(diffLineStats(null, ""), { additions: 0, deletions: 0 });
assert.deepEqual(diffLineStats(null, "a\nb\n"), { additions: 2, deletions: 0 });
assert.deepEqual(diffLineStats("a\nb\n", null), { additions: 0, deletions: 2 });
assert.deepEqual(diffLineStats("a\nb\n", "a\nb\n"), { additions: 0, deletions: 0 });
assert.deepEqual(diffLineStats("a\nb\n", "a\nb\nc\n"), { additions: 1, deletions: 0 });
assert.deepEqual(diffLineStats("a\nb\nc\n", "a\nc\n"), { additions: 0, deletions: 1 });
assert.deepEqual(diffLineStats("a\nb\nc\n", "a\nB\nc\n"), { additions: 1, deletions: 1 });
assert.deepEqual(diffLineStats("a\nb\nc\n", "x\na\nb\nc\ny\n"), { additions: 2, deletions: 0 });
assert.deepEqual(diffLineStats("a\na\n", "a\n"), { additions: 0, deletions: 1 });
assert.deepEqual(diffLineStats("a\na\n", "a\na\na\n"), { additions: 1, deletions: 0 });
assert.deepEqual(diffLineStats("a\r\nb\r\n", "a\nb\nc\n"), { additions: 1, deletions: 0 });

// formatChangesReport — omite archivos sin diff, relativiza a cwd y totaliza
assert.equal(
	formatChangesReport([], "/tmp/proyecto"),
	"Sin cambios en archivos modificados durante la sesión.",
);
assert.equal(
	formatChangesReport(
		[
			{ path: "/tmp/proyecto/sub/b.ts", additions: 1, deletions: 3 },
			{ path: "/tmp/proyecto/a.ts", additions: 2, deletions: 0 },
			{ path: "/tmp/proyecto/igual.ts", additions: 0, deletions: 0 },
		],
		"/tmp/proyecto",
	),
	"Archivos modificados en la sesión (2):\n" +
		"  a.ts  +2 -0\n" +
		"  sub/b.ts  +1 -3\n" +
		"Total: +3 -3 líneas",
);
assert.equal(
	formatChangesReport(
		[{ path: "/tmp/proyecto/a.ts", additions: 2, deletions: 1 }],
		"/tmp/proyecto",
		(color, text) => `<${color}>${text}`,
	),
	"Archivos modificados en la sesión (1):\n" +
		"  a.ts  <success>+2 <error>-1\n" +
		"Total: <success>+2 <error>-1 líneas",
);

// Wiring de la extensión — pi/ctx falsos y archivos reales en un temporal
const { default: changes } = await import("../extensions/changes.ts");
const handlers: Record<string, Array<(event: any, ctx: any) => any>> = {};
const commands: Record<string, any> = {};
changes({
	on: (name: string, fn: (event: any, ctx: any) => any) => {
		if (!handlers[name]) handlers[name] = [];
		handlers[name].push(fn);
	},
	registerCommand: (name: string, options: any) => {
		commands[name] = options;
	},
} as never);
assert.deepEqual(Object.keys(handlers).sort(), ["session_shutdown", "session_start", "tool_call", "tool_result"]);
assert.deepEqual(Object.keys(commands), ["diff"]);

const root = mkdtempSync(join(tmpdir(), "pi-changes-"));
try {
	const a = join(root, "a.txt");
	const newFile = join(root, "new.txt");
	const untouched = join(root, "untouched.txt");
	const gone = join(root, "gone.txt");
	writeFileSync(a, "one\ntwo\nthree\n");
	writeFileSync(untouched, "x\n");
	writeFileSync(gone, "x\ny\n");

	const widgets: Array<{ key: string; content: string[] | undefined }> = [];
	const ctx = {
		cwd: root,
		ui: {
			theme: { fg: (color: string, text: string) => `[${color}:${text}]` },
			setWidget: (key: string, content: string[] | undefined) => widgets.push({ key, content }),
		},
	};
	const widgetText = () => widgets.at(-1)?.content?.join("\n") ?? "";
	const fire = (name: string, event: Record<string, unknown>) => handlers[name][0](event, ctx);

	await fire("session_start", {});
	// primera edición de a.txt: captura baseline original
	await fire("tool_call", { toolName: "edit", toolCallId: "1", input: { path: "a.txt", edits: [] } });
	writeFileSync(a, "one\nTWO\nthree\n");
	// segunda edición: no debe pisar el baseline original
	await fire("tool_call", { toolName: "edit", toolCallId: "2", input: { path: a, edits: [] } });
	writeFileSync(a, "one\nTWO\nthree\nfour\n");
	// edición fallida sin cambios: queda fuera del reporte
	await fire("tool_call", { toolName: "edit", toolCallId: "3", input: { path: "untouched.txt", edits: [] } });
	// alta con write
	await fire("tool_call", { toolName: "write", toolCallId: "4", input: { path: "new.txt", content: "" } });
	writeFileSync(newFile, "a\nb\n");
	// archivo borrado tras ser tocado: cuenta como líneas eliminadas
	await fire("tool_call", { toolName: "edit", toolCallId: "5", input: { path: "gone.txt", edits: [] } });
	rmSync(gone);
	// tool no relacionada: se ignora
	await fire("tool_call", { toolName: "bash", toolCallId: "6", input: { command: "true" } });

	await commands.diff.handler("", ctx);
	assert.equal(widgets.at(-1)?.key, "diff");
	const report = widgetText();
	assert.ok(Array.isArray(widgets.at(-1)?.content));
	assert.match(report, /Archivos modificados en la sesión \(3\):/);
	assert.ok(report.includes('  a.txt  [success:+2] [error:-1]'));
	assert.ok(report.includes('  gone.txt  [success:+0] [error:-2]'));
	assert.ok(report.includes('  new.txt  [success:+2] [error:-0]'));
	assert.ok(report.includes('Total: [success:+4] [error:-3] líneas'));
	assert.ok(!report.includes("untouched"));

	// visible: un edit/write exitoso refresca el widget en tiempo real
	writeFileSync(newFile, "a\nb\nc\n");
	await fire("tool_result", { toolName: "edit", toolCallId: "8", isError: false, input: { path: "new.txt" } });
	assert.ok(widgetText().includes('  new.txt  [success:+3] [error:-0]'));
	assert.ok(widgetText().includes('Total: [success:+5] [error:-3] líneas'));

	// tool_result con error se ignora
	writeFileSync(newFile, "a\nb\nc\nd\n");
	await fire("tool_result", { toolName: "edit", toolCallId: "9", isError: true, input: { path: "new.txt" } });
	assert.ok(widgetText().includes('  new.txt  [success:+3] [error:-0]'));

	// /diff oculta el widget; estando oculto un tool_result no lo reaparece
	await commands.diff.handler("", ctx);
	assert.equal(widgets.at(-1)?.content, undefined);
	await fire("tool_result", { toolName: "edit", toolCallId: "10", isError: false, input: { path: "new.txt" } });
	assert.equal(widgets.at(-1)?.content, undefined);
	// al volver a mostrarlo recalcula con el contenido actual
	await commands.diff.handler("", ctx);
	assert.ok(widgetText().includes('  new.txt  [success:+4] [error:-0]'));
	assert.ok(widgetText().includes('Total: [success:+6] [error:-3] líneas'));

	// session_start y session_shutdown limpian baseline y widget
	await fire("session_start", {});
	assert.equal(widgets.at(-1)?.content, undefined);
	await commands.diff.handler("", ctx);
	assert.equal(widgetText(), "Sin cambios en archivos modificados durante la sesión.");
	await fire("tool_call", { toolName: "edit", toolCallId: "7", input: { path: "a.txt", edits: [] } });
	writeFileSync(a, "one\n");
	await fire("session_shutdown", {});
	assert.equal(widgets.at(-1)?.content, undefined);
	await commands.diff.handler("", ctx);
	assert.equal(widgetText(), "Sin cambios en archivos modificados durante la sesión.");
} finally {
	rmSync(root, { recursive: true, force: true });
}

console.log("changes: all checks passed");
