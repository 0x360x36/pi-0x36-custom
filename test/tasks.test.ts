import assert from "node:assert";
import {
	applyTaskAction,
	emptyTaskState,
	formatTaskList,
	normalizeTaskArgs,
	normalizeTaskStatus,
	reconstructTaskState,
	renderTaskWidget,
	SPINNER_FRAMES,
	TASK_WIDGET_KEY,
	type TaskState,
} from "../extensions/lib/tasks.ts";

// normalizeTaskStatus — alias comunes que suelen mandar los modelos
assert.equal(normalizeTaskStatus("pending"), "pending");
assert.equal(normalizeTaskStatus("todo"), "pending");
assert.equal(normalizeTaskStatus("in-progress"), "in_progress");
assert.equal(normalizeTaskStatus("in progress"), "in_progress");
assert.equal(normalizeTaskStatus("doing"), "in_progress");
assert.equal(normalizeTaskStatus("done"), "completed");
assert.equal(normalizeTaskStatus("complete"), "completed");
assert.equal(normalizeTaskStatus("finished"), "completed");
assert.equal(normalizeTaskStatus("bogus"), undefined);
assert.equal(normalizeTaskStatus(42), undefined);

// normalizeTaskArgs — strings → objetos y alias de status normalizados
assert.deepEqual(
	normalizeTaskArgs({
		action: "set",
		items: ["leer código", { text: "arreglar bug", status: "done" }],
	}),
	{
		action: "set",
		items: [{ text: "leer código" }, { text: "arreglar bug", status: "completed" }],
	},
);
assert.deepEqual(normalizeTaskArgs({ action: "update", id: 1, status: "in-progress" }), {
	action: "update",
	id: 1,
	status: "in_progress",
});
assert.deepEqual(normalizeTaskArgs(null), {});

// set — reemplaza la lista, ids 1..n y status default pending
const initial = emptyTaskState();
const setResult = applyTaskAction(initial, {
	action: "set",
	items: [
		{ text: "  explorar repo  " },
		{ text: "implementar todo", status: "in_progress" },
		{ text: "tests", status: "completed" },
	],
});
assert.deepEqual(setResult.state, {
	todos: [
		{ id: 1, text: "explorar repo", status: "pending" },
		{ id: 2, text: "implementar todo", status: "in_progress" },
		{ id: 3, text: "tests", status: "completed" },
	],
	nextId: 4,
});
assert.deepEqual(setResult.details.todos, setResult.state.todos);
assert.match(setResult.message, /1\/3 completed/);
assert.match(setResult.message, /#2 \[in_progress\] implementar todo/);
// no muta el estado previo
assert.deepEqual(initial, { todos: [], nextId: 1 });

// set acepta strings y set vacío limpia
const fromStrings = applyTaskAction(initial, { action: "set", items: ["uno", "dos"] });
assert.deepEqual(fromStrings.state.todos.map((t) => t.text), ["uno", "dos"]);
const clearedBySet = applyTaskAction(fromStrings.state, { action: "set", items: [] });
assert.deepEqual(clearedBySet.state, { todos: [], nextId: 1 });
assert.equal(clearedBySet.message, "Task list cleared");

// errores de set no mutan estado
const badSet = applyTaskAction(fromStrings.state, { action: "set", items: ["ok", "   "] });
assert.match(badSet.details.error ?? "", /item 2/);
assert.deepEqual(badSet.state, fromStrings.state);
const badStatus = applyTaskAction(fromStrings.state, {
	action: "set",
	items: [{ text: "x", status: "bogus" as never }],
});
assert.match(badStatus.details.error ?? "", /invalid status/);
assert.deepEqual(badStatus.state, fromStrings.state);
const missingItems = applyTaskAction(fromStrings.state, { action: "set" });
assert.match(missingItems.details.error ?? "", /items array required/);

// add — usa nextId y conserva el resto
const added = applyTaskAction(setResult.state, { action: "add", text: "  revisar  " });
assert.deepEqual(added.state.todos.at(-1), { id: 4, text: "revisar", status: "pending" });
assert.equal(added.state.nextId, 5);
assert.match(added.message, /Added task #4 \[pending\]: revisar/);
const addedDone = applyTaskAction(added.state, {
	action: "add",
	text: "cerrar",
	status: "completed",
});
assert.equal(addedDone.state.todos.at(-1)?.status, "completed");
const addNoText = applyTaskAction(added.state, { action: "add", text: "  " });
assert.match(addNoText.details.error ?? "", /text required/);
assert.deepEqual(addNoText.state, added.state);

// update — status y/o texto por id
const updated = applyTaskAction(addedDone.state, { action: "update", id: 1, status: "completed" });
assert.equal(updated.state.todos[0].status, "completed");
assert.match(updated.message, /Updated task #1 \[completed\]: explorar repo/);
const renamed = applyTaskAction(updated.state, { action: "update", id: 2, text: "  implementar widget  " });
assert.equal(renamed.state.todos[1].text, "implementar widget");
assert.equal(renamed.state.todos[1].status, "in_progress");
const updateMissing = applyTaskAction(renamed.state, { action: "update", id: 2 });
assert.match(updateMissing.details.error ?? "", /text or status required/);
const updateNotFound = applyTaskAction(renamed.state, { action: "update", id: 99, status: "pending" });
assert.match(updateNotFound.details.error ?? "", /#99 not found/);
const updateInvalidStatus = applyTaskAction(renamed.state, {
	action: "update",
	id: 2,
	status: "nope" as never,
});
assert.match(updateInvalidStatus.details.error ?? "", /invalid status/);
assert.deepEqual(updateInvalidStatus.state, renamed.state);

// remove — borra por id; id inexistente es error
const removed = applyTaskAction(renamed.state, { action: "remove", id: 2 });
assert.deepEqual(removed.state.todos.map((t) => t.id), [1, 3, 4, 5]);
assert.match(removed.message, /Removed task #2: implementar widget/);
const removeMissing = applyTaskAction(renamed.state, { action: "remove", id: 99 });
assert.match(removeMissing.details.error ?? "", /#99 not found/);
assert.deepEqual(removeMissing.state, renamed.state);

// clear — vacía y resetea nextId
const cleared = applyTaskAction(removed.state, { action: "clear" });
assert.deepEqual(cleared.state, { todos: [], nextId: 1 });
assert.match(cleared.message, /Cleared 4 task/);
const clearEmpty = applyTaskAction(cleared.state, { action: "clear" });
assert.equal(clearEmpty.message, "Task list already empty");

// list — devuelve la lista actual sin cambios
const listed = applyTaskAction(removed.state, { action: "list" });
assert.deepEqual(listed.state, removed.state);
assert.equal(listed.message, formatTaskList(removed.state.todos));
const listedEmpty = applyTaskAction(emptyTaskState(), { action: "list" });
assert.equal(listedEmpty.message, "No tasks");

// acción desconocida
const unknown = applyTaskAction(removed.state, { action: "nope" as never });
assert.match(unknown.details.error ?? "", /unknown action: nope/);
assert.deepEqual(unknown.state, removed.state);

// reconstructTaskState — último toolResult todo de la rama manda
const branch = [
	{ type: "message", message: { role: "user", content: "hola" } },
	{ type: "message", message: { role: "toolResult", toolName: "bash", details: { todos: [] } } },
	{
		type: "message",
		message: {
			role: "toolResult",
			toolName: "tasks",
			details: {
				action: "set",
				todos: [
					{ id: 1, text: "uno", status: "pending" },
					{ id: 2, text: "dos", status: "done" },
				],
				nextId: 3,
			},
		},
	},
	{
		type: "message",
		message: {
			role: "toolResult",
			toolName: "tasks",
			details: {
				action: "update",
				todos: [{ id: 2, text: "dos", status: "completed" }],
				nextId: 2,
			},
		},
	},
	{ type: "custom", customType: "x", data: {} },
];
const reconstructed = reconstructTaskState(branch);
assert.deepEqual(reconstructed, {
	todos: [{ id: 2, text: "dos", status: "completed" }],
	nextId: 3, // nextId corrupto (<= maxId) se corrige a maxId+1
});
// ramas antiguas con toolName "todo" siguen reconstruyendo tras el rename
assert.deepEqual(
	reconstructTaskState([
		{
			type: "message",
			message: {
				role: "toolResult",
				toolName: "todo",
				details: { action: "set", todos: [{ id: 1, text: "viejo", status: "pending" }], nextId: 2 },
			},
		},
	]),
	{ todos: [{ id: 1, text: "viejo", status: "pending" }], nextId: 2 },
);
assert.deepEqual(reconstructTaskState([]), { todos: [], nextId: 1 });
assert.deepEqual(reconstructTaskState([{ type: "message", message: { role: "toolResult", toolName: "tasks", details: "bad" } }]), {
	todos: [],
	nextId: 1,
});
// id no entero o < 1 en details corruptos se descarta
assert.deepEqual(
	reconstructTaskState([
		{
			type: "message",
			message: {
				role: "toolResult",
				toolName: "tasks",
				details: { action: "set", todos: [{ id: 0.5, text: "x", status: "pending" }], nextId: 1 },
			},
		},
	]),
	{ todos: [], nextId: 1 },
);

// renderTaskWidget — header progreso, iconos por status, tope de 8 + resumen
const theme = { fg: (_color: string, text: string) => text };
assert.deepEqual(renderTaskWidget([], theme), []);
const widget = renderTaskWidget(
	[
		{ id: 1, text: "uno", status: "completed" },
		{ id: 2, text: "dos", status: "in_progress" },
		{ id: 3, text: "tres", status: "pending" },
	],
	theme,
);
assert.equal(widget[0], "Tasks 1/3 completed");
assert.deepEqual(widget.slice(1), ["✓ #1 uno", "⠋ #2 dos", "○ #3 tres"]);
const spun = renderTaskWidget(
	[
		{ id: 1, text: "uno", status: "completed" },
		{ id: 2, text: "dos", status: "in_progress" },
		{ id: 3, text: "tres", status: "pending" },
	],
	theme,
	1,
);
assert.equal(spun[2], "⠙ #2 dos");
assert.equal(renderTaskWidget([{ id: 1, text: "x", status: "in_progress" }], theme, 10)[1].split(" ")[0], SPINNER_FRAMES[0]);

const many: TaskState["todos"] = Array.from({ length: 10 }, (_, i) => ({
	id: i + 1,
	text: `tarea ${i + 1}`,
	status: "pending",
}));
const widgetMany = renderTaskWidget(many, theme);
assert.equal(widgetMany.length, 10); // header + 8 tareas + "+2 more"
assert.equal(widgetMany.at(-1), "… +2 more");

// wiring de la extensión — pi/ctx falsos, sin TUI real
const { default: tasksExtension } = await import("../extensions/tasks.ts");
const handlers: Record<string, Array<(event: any, ctx: any) => any>> = {};
let toolDef: any;
tasksExtension({
	on: (name: string, fn: (event: any, ctx: any) => any) => {
		(handlers[name] ??= []).push(fn);
	},
	registerTool: (def: any) => {
		toolDef = def;
	},
} as never);
assert.equal(toolDef.name, "tasks");
assert.equal(toolDef.executionMode, "sequential");
assert.match(toolDef.promptSnippet, /tasks/i);
assert.ok(toolDef.promptGuidelines.every((g: string) => g.includes("tasks")));
assert.deepEqual(toolDef.parameters.properties.action.enum, [
	"list",
	"set",
	"add",
	"update",
	"remove",
	"clear",
]);

const widgets: Array<[string, string[] | undefined]> = [];
const fakeCtx = {
	ui: {
		theme,
		setWidget: (key: string, lines: string[] | undefined) => widgets.push([key, lines]),
	},
	sessionManager: {
		branch: [] as unknown[],
		getBranch() {
			return this.branch;
		},
	},
};
const fire = (name: string, event: Record<string, unknown> = {}) => handlers[name][0](event, fakeCtx);
const runTool = async (params: unknown) =>
	toolDef.execute("call-1", params, undefined, undefined, fakeCtx) as Promise<{
		content: Array<{ type: string; text: string }>;
		details: { todos: Array<{ id: number; text: string; status: string }>; nextId: number; error?: string };
		isError?: boolean;
	}>;

// before_agent_start inyecta la sección de workflow en el system prompt
const promptEvent = { systemPromptOptions: { sections: {} as Record<string, string> } };
const promptResult = handlers.before_agent_start[0](promptEvent, fakeCtx);
assert.equal(promptResult, undefined);
assert.match(promptEvent.systemPromptOptions.sections.tasks, /Workflow obligatorio/);
assert.match(promptEvent.systemPromptOptions.sections.tasks, /2\+ pasos/);
assert.match(promptEvent.systemPromptOptions.sections.tasks, /in_progress/);
assert.match(promptEvent.systemPromptOptions.sections.tasks, /completed/);

// session_start reconstruye desde la rama y pinta el widget
fakeCtx.sessionManager.branch = [
	{
		type: "message",
		message: {
			role: "toolResult",
			toolName: "tasks",
			details: {
				action: "set",
				todos: [{ id: 1, text: "previo", status: "completed" }],
				nextId: 2,
			},
		},
	},
];
await fire("session_start");
assert.deepEqual(widgets.at(-1), [TASK_WIDGET_KEY, ["Tasks 1/1 completed", "✓ #1 previo"]]);
const listedAfterResume = await runTool({ action: "list" });
assert.match(listedAfterResume.content[0].text, /#1 \[completed\] previo/);

// tool set → widget sobre el editor + details persistibles
const setOut = await runTool({ action: "set", items: ["planear", "hacer"] });
assert.deepEqual(setOut.details.todos, [
	{ id: 1, text: "planear", status: "pending" },
	{ id: 2, text: "hacer", status: "pending" },
]);
assert.equal(setOut.details.nextId, 3);
assert.deepEqual(widgets.at(-1), [
	TASK_WIDGET_KEY,
	["Tasks 0/2 completed", "○ #1 planear", "○ #2 hacer"],
]);

// prepareArguments + update → estado y widget actualizados
const prepared = toolDef.prepareArguments({ action: "update", id: 1, status: "in-progress" });
const updateOut = await runTool(prepared);
assert.equal(updateOut.details.todos[0].status, "in_progress");
assert.deepEqual(widgets.at(-1), [
	TASK_WIDGET_KEY,
	["Tasks 0/2 completed", "⠋ #1 planear", "○ #2 hacer"],
]);

// error de tool mantiene estado y widget
const errorOut = await runTool({ action: "update", id: 99, status: "completed" });
assert.match(errorOut.content[0].text, /Error: task #99 not found/);
assert.equal(errorOut.isError, true);
assert.equal(updateOut.isError, false);
assert.deepEqual(errorOut.details.todos, updateOut.details.todos);

// clear → limpia widget (undefined)
await runTool({ action: "clear" });
assert.deepEqual(widgets.at(-1), [TASK_WIDGET_KEY, undefined]);

// session_tree reconstruye la rama nueva (vacía → limpia widget y estado)
fakeCtx.sessionManager.branch = [];
await fire("session_tree");
assert.deepEqual(widgets.at(-1), [TASK_WIDGET_KEY, undefined]);
const listedAfterTree = await runTool({ action: "list" });
assert.equal(listedAfterTree.content[0].text, "No tasks");

// session_shutdown limpia liveCtx; el tool sin ctx sigue funcionando con estado en memoria
await fire("session_shutdown");
const noCtxOut = await toolDef.execute(
	"call-2",
	{ action: "add", text: "sin ctx" },
	undefined,
	undefined,
	undefined,
);
assert.match(noCtxOut.content[0].text, /Added task #1 \[pending\]: sin ctx/);

console.log("tasks: all checks passed");
