/**
 * todo — lista de tareas actualizable por el modelo, visible sobre el editor.
 *
 * - Tool `todo` para que el LLM cree/actualice la lista (set/add/update/remove/clear/list).
 * - Widget persistente sobre el editor (ctx.ui.setWidget, placement default aboveEditor).
 * - Estado guardado en details de cada tool result → se reconstruye desde la rama
 *   de sesión (session_start / session_tree), así los branches tienen su lista correcta.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	applyTodoAction,
	emptyTodoState,
	normalizeTodoArgs,
	reconstructTodoState,
	renderTodoWidget,
	TODO_WIDGET_KEY,
	type TodoParams,
	type TodoState,
} from "./lib/todo.ts";

const TODO_PARAMETERS = {
	type: "object",
	properties: {
		action: {
			type: "string",
			enum: ["list", "set", "add", "update", "remove", "clear"],
			description:
				"list = show tasks; set = replace the whole list from items; add = append one task; update = change status/text of an id; remove = delete an id; clear = empty the list.",
		},
		items: {
			type: "array",
			description:
				"Full task list for action=set. Each item: {text, status?}; status defaults to pending. Strings are accepted too.",
			items: {
				type: "object",
				properties: {
					text: { type: "string", description: "Task description." },
					status: {
						type: "string",
						enum: ["pending", "in_progress", "completed"],
						description: "Task status (default pending).",
					},
				},
				required: ["text"],
				additionalProperties: false,
			},
		},
		text: { type: "string", description: "Task text for add, or replacement text for update." },
		id: { type: "number", description: "Task id for update or remove." },
		status: {
			type: "string",
			enum: ["pending", "in_progress", "completed"],
			description: "Task status for add or update.",
		},
	},
	required: ["action"],
	additionalProperties: false,
} as const;

export default function (pi: ExtensionAPI) {
	let state: TodoState = emptyTodoState();
	let liveCtx: ExtensionContext | null = null;

	const renderWidget = (ctx: ExtensionContext | null) => {
		if (!ctx?.ui) return;
		const lines = renderTodoWidget(state.todos, ctx.ui.theme);
		ctx.ui.setWidget(TODO_WIDGET_KEY, lines.length ? lines : undefined);
	};

	const reconstruct = (ctx: ExtensionContext) => {
		state = reconstructTodoState(ctx.sessionManager.getBranch());
		liveCtx = ctx;
		renderWidget(ctx);
	};

	pi.on("session_start", async (_event, ctx) => reconstruct(ctx));
	pi.on("session_tree", async (_event, ctx) => reconstruct(ctx));
	pi.on("session_shutdown", async () => {
		liveCtx = null;
	});

	pi.registerTool({
		name: "todo",
		label: "Todo",
		description:
			"Maintain an updatable task list visible above the editor. Actions: set (replace the full list from items), add (append text), update (change status/text by id), remove (delete id), clear, list. Statuses: pending, in_progress, completed. Use it to plan multi-step work, mark the current task in_progress, and mark tasks completed only when the work is done and verified.",
		promptSnippet: "Maintain the visible todo task list with set/add/update/remove/clear/list",
		promptGuidelines: [
			"Use todo to break multi-step work into a task list before starting and keep the list updated as tasks begin and finish.",
			'Use todo with action "update" to mark a task in_progress when starting it and completed only after verifying the work; keep the visible list accurate.',
		],
		parameters: TODO_PARAMETERS as never,
		executionMode: "sequential",
		prepareArguments: (args) => normalizeTodoArgs(args) as never,
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			// SAFETY: pi passes the tool context here; tests may omit it and rely on liveCtx.
			const c = (ctx as unknown as ExtensionContext | undefined) ?? liveCtx;
			const result = applyTodoAction(state, params as TodoParams);
			state = result.state;
			if (c) {
				liveCtx = c;
				renderWidget(c);
			}
			return {
				content: [{ type: "text", text: result.message }],
				details: result.details,
				isError: result.details.error !== undefined,
			};
		},
	});
}
