import assert from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	collectRepoChanges,
	diffLineStats,
	formatChangesReport,
	parseNumstatZ,
} from "../extensions/lib/diff.ts";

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

// parseNumstatZ — NUL-separado, binario (`-`) cuenta como 0 y se omite
assert.deepEqual(parseNumstatZ("2\t1\tsub/a.txt\0-\t-\timg.png\0", "/repo"), [
	{ path: "/repo/sub/a.txt", additions: 2, deletions: 1 },
]);

// formatChangesReport — omite archivos sin diff, relativiza a cwd y totaliza
assert.equal(formatChangesReport([], "/tmp/proyecto"), "Sin cambios en el repositorio.");
assert.equal(
	formatChangesReport(
		[
			{ path: "/tmp/proyecto/sub/b.ts", additions: 1, deletions: 3 },
			{ path: "/tmp/proyecto/a.ts", additions: 2, deletions: 0 },
			{ path: "/tmp/proyecto/igual.ts", additions: 0, deletions: 0 },
		],
		"/tmp/proyecto",
	),
	"Archivos modificados en el repositorio (2):\n" +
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
	"Archivos modificados en el repositorio (1):\n" +
		"  a.ts  <success>+2 <error>-1\n" +
		"Total: <success>+2 <error>-1 líneas",
);

// fuera de un repo git no hay cambios
const plain = mkdtempSync(join(tmpdir(), "pi-diff-plain-"));
try {
	assert.deepEqual(await collectRepoChanges(plain), []);
} finally {
	rmSync(plain, { recursive: true, force: true });
}

// Wiring de la extensión — repo git real en un temporal
const { default: diffExt } = await import("../extensions/diff.ts");
const handlers: Record<string, Array<(event: any, ctx: any) => any>> = {};
const commands: Record<string, any> = {};
diffExt({
	on: (name: string, fn: (event: any, ctx: any) => any) => {
		if (!handlers[name]) handlers[name] = [];
		handlers[name].push(fn);
	},
	registerCommand: (name: string, options: any) => {
		commands[name] = options;
	},
} as never);
assert.deepEqual(Object.keys(handlers).sort(), ["session_shutdown", "session_start", "tool_result"]);
assert.deepEqual(Object.keys(commands), ["diff"]);

const root = mkdtempSync(join(tmpdir(), "pi-diff-"));
const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: root, stdio: "ignore" });
try {
	const a = join(root, "a.txt");
	const newFile = join(root, "new.txt");
	const untouched = join(root, "untouched.txt");
	const gone = join(root, "gone.txt");
	const staged = join(root, "staged.txt");
	writeFileSync(a, "one\ntwo\nthree\n");
	writeFileSync(untouched, "x\n");
	writeFileSync(gone, "x\ny\n");
	git("init", "-q");
	git("config", "user.email", "test@example.com");
	git("config", "user.name", "test");
	git("add", ".");
	git("commit", "-qm", "init");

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
	// cambios del repo: edit unstaged + untracked + delete
	writeFileSync(a, "one\nTWO\nthree\n");
	writeFileSync(newFile, "a\nb\n");
	writeFileSync(join(root, "pic.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 10, 10, 10, 1, 2]));
	rmSync(gone);

	await commands.diff.handler("", ctx);
	assert.equal(widgets.at(-1)?.key, "diff");
	const report = widgetText();
	assert.ok(Array.isArray(widgets.at(-1)?.content));
	assert.match(report, /Archivos modificados en el repositorio \(3\):/);
	assert.ok(report.includes('  a.txt  [success:+1] [error:-1]'));
	assert.ok(report.includes('  gone.txt  [success:+0] [error:-2]'));
	assert.ok(report.includes('  new.txt  [success:+2] [error:-0]'));
	assert.ok(report.includes('Total: [success:+3] [error:-3] líneas'));
	assert.ok(!report.includes("untouched"));
	assert.ok(!report.includes("pic.png"));

	// visible: un tool_result exitoso refresca el widget en tiempo real
	writeFileSync(newFile, "a\nb\nc\n");
	await fire("tool_result", { toolName: "edit", toolCallId: "8", isError: false });
	assert.ok(widgetText().includes('  new.txt  [success:+3] [error:-0]'));
	assert.ok(widgetText().includes('Total: [success:+4] [error:-3] líneas'));

	// tool_result con error se ignora
	writeFileSync(newFile, "a\nb\nc\nd\n");
	await fire("tool_result", { toolName: "edit", toolCallId: "9", isError: true });
	assert.ok(widgetText().includes('  new.txt  [success:+3] [error:-0]'));

	// /diff oculta el widget; estando oculto un tool_result no lo reaparece
	await commands.diff.handler("", ctx);
	assert.equal(widgets.at(-1)?.content, undefined);
	await fire("tool_result", { toolName: "edit", toolCallId: "10", isError: false });
	assert.equal(widgets.at(-1)?.content, undefined);
	// al volver a mostrarlo recalcula con el contenido actual
	await commands.diff.handler("", ctx);
	assert.ok(widgetText().includes('  new.txt  [success:+4] [error:-0]'));
	assert.ok(widgetText().includes('Total: [success:+5] [error:-3] líneas'));

	// staged + unstaged contra HEAD se suman en el mismo reporte
	writeFileSync(staged, "s1\ns2\n");
	git("add", "staged.txt");
	await fire("tool_result", { toolName: "bash", toolCallId: "11", isError: false });
	assert.ok(widgetText().includes('  staged.txt  [success:+2] [error:-0]'));
	assert.ok(widgetText().includes("(4):"));

	// session_start/shutdown ocultan el widget pero no borran los cambios del repo
	await fire("session_start", {});
	assert.equal(widgets.at(-1)?.content, undefined);
	await commands.diff.handler("", ctx);
	assert.ok(widgetText().includes("(4):"));
	await fire("session_shutdown", {});
	assert.equal(widgets.at(-1)?.content, undefined);
	await commands.diff.handler("", ctx);
	assert.ok(widgetText().includes("(4):"));
} finally {
	rmSync(root, { recursive: true, force: true });
}

console.log("diff: all checks passed");
