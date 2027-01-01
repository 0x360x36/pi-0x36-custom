/**
 * tasks — lista de tareas actualizable por el modelo, visible sobre el editor.
 *
 * - Tool `tasks` para que el LLM cree/actualice la lista (set/add/update/remove/clear/list).
 * - Widget persistente sobre el editor (ctx.ui.setWidget, placement default aboveEditor).
 * - Spinner braille en las tareas in_progress (tick solo mientras haya alguna).
 * - Estado guardado en details de cada tool result → se reconstruye desde la rama
 *   de sesión (session_start / session_tree), así los branches tienen su lista correcta.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	applyTaskAction,
	emptyTaskState,
	normalizeTaskArgs,
	reconstructTaskState,
	renderTaskWidget,
	SPINNER_FRAMES,
	SPINNER_MS,
	TASK_WIDGET_KEY,
	type TaskParams,
	type TaskState,
} from "./lib/tasks.ts";

const TASK_PARAMETERS = {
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
	let state: TaskState = emptyTaskState();
	let liveCtx: ExtensionContext | null = null;
	let spinFrame = 0;
	let spinTimer: ReturnType<typeof setInterval> | null = null;

	const hasInProgress = () => state.todos.some((todo) => todo.status === "in_progress");

	const stopSpinner = () => {
		if (spinTimer) clearInterval(spinTimer);
		spinTimer = null;
	};

	const paint = (ctx: ExtensionContext) => {
		const lines = renderTaskWidget(state.todos, ctx.ui.theme, spinFrame);
		ctx.ui.setWidget(TASK_WIDGET_KEY, lines.length ? lines : undefined);
	};

	const renderWidget = (ctx: ExtensionContext | null) => {
		if (!ctx?.ui) return;
		if (!hasInProgress()) {
			stopSpinner();
			spinFrame = 0;
		}
		paint(ctx);
		if (hasInProgress() && !spinTimer) {
			spinTimer = setInterval(() => {
				const c = liveCtx;
				if (!c?.ui || !hasInProgress()) {
					stopSpinner();
					return;
				}
				spinFrame = (spinFrame + 1) % SPINNER_FRAMES.length;
				paint(c);
			}, SPINNER_MS);
		}
	};

	const reconstruct = (ctx: ExtensionContext) => {
		stopSpinner();
		spinFrame = 0;
		state = reconstructTaskState(ctx.sessionManager.getBranch());
		liveCtx = ctx;
		renderWidget(ctx);
	};

	pi.on("session_start", async (_event, ctx) => reconstruct(ctx));
	pi.on("session_tree", async (_event, ctx) => reconstruct(ctx));
	pi.on("session_shutdown", async () => {
		stopSpinner();
		liveCtx = null;
	});

	// Sección propia del system prompt (pi la parchea por diff sin invalidar el resto).
	pi.on("before_agent_start", (event) => {
		event.systemPromptOptions.sections.tasks = [
			"Workflow obligatorio con el tool `tasks` (lista visible sobre el editor):",
			'- Si la petición requiere 2+ pasos o 2+ tool calls, ANTES de tocar archivos crea el plan con `tasks` action "set" (lista completa; los ids se asignan solos).',
			'- Marca una tarea `in_progress` con action "update" antes de empezar a trabajar en ella; márcala `completed` solo después de verificar el resultado, y pasa a la siguiente.',
			'- Mantén la lista al día si cambia el alcance (add/update/remove) y ciérrala con "clear" al terminar o abandonar el plan.',
			"- Omite la lista solo en respuestas triviales de un solo paso.",
		].join("\n");
	});

	pi.registerTool({
		name: "tasks",
		label: "Tasks",
		description:
			"Maintain an updatable task list visible above the editor. Actions: set (replace the full list from items), add (append text), update (change status/text by id), remove (delete id), clear, list. Statuses: pending, in_progress, completed. Use it to plan multi-step work, mark the current task in_progress, and mark tasks completed only when the work is done and verified.",
		promptSnippet: "Maintain the visible tasks list with set/add/update/remove/clear/list",
		promptGuidelines: [
			"Use tasks to create a visible task list before starting any request that needs 2+ steps or 2+ tool calls, and keep it updated as tasks begin and finish.",
			'Use tasks with action "update" to mark a task in_progress before working on it and completed only after verifying the work; clear the list when the plan is done.',
		],
		parameters: TASK_PARAMETERS as never,
		executionMode: "sequential",
		prepareArguments: (args) => normalizeTaskArgs(args) as never,
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			// SAFETY: pi passes the tool context here; tests may omit it and rely on liveCtx.
			const c = (ctx as unknown as ExtensionContext | undefined) ?? liveCtx;
			const result = applyTaskAction(state, params as TaskParams);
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
