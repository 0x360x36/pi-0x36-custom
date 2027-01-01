/**
 * Helpers puros para la extensión tasks — estado de la lista de tareas,
 * acciones del tool, reconstrucción desde la rama de sesión y render del
 * widget sobre el editor. Sin dependencias de pi/typebox, testeable con
 * `node test/tasks.test.ts`.
 */

export const TASK_WIDGET_KEY = "tasks";
export const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
export const SPINNER_MS = 80;
export const TASK_STATUSES = ["pending", "in_progress", "completed"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export interface TaskItem {
	id: number;
	text: string;
	status: TaskStatus;
}

export interface TaskState {
	todos: TaskItem[];
	nextId: number;
}

export type TaskAction = "list" | "set" | "add" | "update" | "remove" | "clear";

export interface TaskItemInput {
	text: string;
	status?: TaskStatus;
}

export interface TaskParams {
	action: TaskAction;
	items?: Array<TaskItemInput | string>;
	text?: string;
	id?: number;
	status?: TaskStatus;
}

export interface TaskDetails {
	action: TaskAction | string;
	todos: TaskItem[];
	nextId: number;
	error?: string;
}

export interface TaskActionResult {
	state: TaskState;
	details: TaskDetails;
	message: string;
}

export interface TaskTheme {
	fg(color: string, text: string): string;
}

export function emptyTaskState(): TaskState {
	return { todos: [], nextId: 1 };
}

export function normalizeTaskStatus(value: unknown): TaskStatus | undefined {
	if (typeof value !== "string") return undefined;
	const v = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
	if (v === "pending" || v === "todo" || v === "open") return "pending";
	if (v === "in_progress" || v === "inprogress" || v === "active" || v === "doing" || v === "started")
		return "in_progress";
	if (v === "completed" || v === "complete" || v === "done" || v === "finished") return "completed";
	return undefined;
}

// Normaliza lo que manda el modelo antes de validar el schema (items como
// strings, alias de status como done/in-progress).
export function normalizeTaskArgs(args: unknown): TaskParams {
	const raw = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
	const out: Record<string, unknown> = { ...raw };
	if (Array.isArray(raw.items)) {
		out.items = raw.items.map((item) => {
			if (typeof item === "string") return { text: item };
			if (item && typeof item === "object") {
				const obj = { ...(item as Record<string, unknown>) };
				if (typeof obj.status === "string") {
					const status = normalizeTaskStatus(obj.status);
					if (status) obj.status = status;
				}
				return obj;
			}
			return item;
		});
	}
	if (typeof raw.status === "string") {
		const status = normalizeTaskStatus(raw.status);
		if (status) out.status = status;
	}
	// SAFETY: out keeps the model's raw fields; applyTaskAction validates every field before use.
	return out as unknown as TaskParams;
}

function cloneTodos(todos: readonly TaskItem[]): TaskItem[] {
	return todos.map((todo) => ({ ...todo }));
}

function sanitizeTaskItem(raw: unknown): TaskItem | null {
	if (!raw || typeof raw !== "object") return null;
	const r = raw as Record<string, unknown>;
	if (typeof r.id !== "number" || !Number.isFinite(r.id)) return null;
	const id = Math.floor(r.id);
	if (id < 1) return null;
	if (typeof r.text !== "string") return null;
	const status = normalizeTaskStatus(r.status) ?? "pending";
	return { id, text: r.text, status };
}

// La rama guarda cada resultado del tool con el snapshot completo en details;
// el último resultado del branch reconstruye el estado exacto de ese punto.
export function reconstructTaskState(entries: readonly unknown[]): TaskState {
	let state = emptyTaskState();
	for (const entry of entries) {
		if (!entry || typeof entry !== "object") continue;
		const e = entry as { type?: unknown; message?: unknown };
		if (e.type !== "message" || !e.message || typeof e.message !== "object") continue;
		const msg = e.message as { role?: unknown; toolName?: unknown; details?: unknown };
		// acepta "todo" para reconstruir ramas antiguas tras el rename
		if (msg.role !== "toolResult" || (msg.toolName !== "tasks" && msg.toolName !== "todo")) continue;
		const details = msg.details as Partial<TaskDetails> | undefined;
		if (!details || !Array.isArray(details.todos)) continue;
		const todos = details.todos.map(sanitizeTaskItem).filter((t): t is TaskItem => t !== null);
		const maxId = todos.reduce((max, todo) => Math.max(max, todo.id), 0);
		const rawNext = details.nextId;
		const nextId =
			typeof rawNext === "number" && Number.isFinite(rawNext) && rawNext > maxId
				? Math.floor(rawNext)
				: maxId + 1;
		state = { todos, nextId };
	}
	return state;
}

export function formatTaskList(todos: readonly TaskItem[]): string {
	if (todos.length === 0) return "No tasks";
	return todos.map((todo) => `#${todo.id} [${todo.status}] ${todo.text}`).join("\n");
}

function summaryLine(todos: readonly TaskItem[]): string {
	const done = todos.filter((todo) => todo.status === "completed").length;
	return `${done}/${todos.length} completed`;
}

function rawItemText(raw: TaskItemInput | string | undefined): string {
	if (typeof raw === "string") return raw.trim();
	if (raw && typeof raw === "object" && typeof raw.text === "string") return raw.text.trim();
	return "";
}

export function applyTaskAction(state: TaskState, params: TaskParams): TaskActionResult {
	const action = String(params?.action ?? "");
	const current = cloneTodos(state.todos);
	const nextId = Number.isFinite(state.nextId) && state.nextId > 0 ? Math.floor(state.nextId) : 1;

	const fail = (error: string): TaskActionResult => {
		const snapshot = cloneTodos(current);
		return {
			state: { todos: cloneTodos(snapshot), nextId },
			details: { action, todos: snapshot, nextId, error },
			message: `Error: ${error}`,
		};
	};

	if (action === "list") {
		const snapshot = cloneTodos(current);
		return {
			state: { todos: cloneTodos(snapshot), nextId },
			details: { action, todos: snapshot, nextId },
			message: formatTaskList(snapshot),
		};
	}

	if (action === "set") {
		if (!Array.isArray(params.items)) return fail("items array required for set");
		const parsed: TaskItem[] = [];
		for (let i = 0; i < params.items.length; i++) {
			const raw = params.items[i];
			const text = rawItemText(raw);
			if (!text) return fail(`item ${i + 1} needs non-empty text`);
			const rawStatus =
				raw && typeof raw === "object" ? (raw as { status?: unknown }).status : undefined;
			const status = rawStatus === undefined ? "pending" : normalizeTaskStatus(rawStatus);
			if (!status) return fail(`item ${i + 1} has invalid status: ${String(rawStatus)}`);
			parsed.push({ id: i + 1, text, status });
		}
		const newNextId = parsed.length + 1;
		const message = parsed.length
			? `Task list set (${summaryLine(parsed)}):\n${formatTaskList(parsed)}`
			: "Task list cleared";
		return {
			state: { todos: cloneTodos(parsed), nextId: newNextId },
			details: { action, todos: parsed, nextId: newNextId },
			message,
		};
	}

	if (action === "add") {
		const text = typeof params.text === "string" ? params.text.trim() : "";
		if (!text) return fail("text required for add");
		const status =
			params.status === undefined ? "pending" : normalizeTaskStatus(params.status);
		if (!status) return fail(`invalid status: ${String(params.status)}`);
		const item: TaskItem = { id: nextId, text, status };
		const todos = [...current, item];
		const newNextId = nextId + 1;
		return {
			state: { todos: cloneTodos(todos), nextId: newNextId },
			details: { action, todos, nextId: newNextId },
			message: `Added task #${item.id} [${item.status}]: ${item.text}\n${formatTaskList(todos)}`,
		};
	}

	if (action === "update") {
		if (typeof params.id !== "number" || !Number.isFinite(params.id)) return fail("id required for update");
		const todo = current.find((t) => t.id === params.id);
		if (!todo) return fail(`task #${params.id} not found`);
		const hasText = typeof params.text === "string" && params.text.trim().length > 0;
		const hasStatus = params.status !== undefined;
		if (!hasText && !hasStatus) return fail("text or status required for update");
		if (hasStatus) {
			const status = normalizeTaskStatus(params.status);
			if (!status) return fail(`invalid status: ${String(params.status)}`);
			todo.status = status;
		}
		if (hasText) todo.text = (params.text as string).trim();
		return {
			state: { todos: cloneTodos(current), nextId },
			details: { action, todos: current, nextId },
			message: `Updated task #${todo.id} [${todo.status}]: ${todo.text}\n${formatTaskList(current)}`,
		};
	}

	if (action === "remove") {
		if (typeof params.id !== "number" || !Number.isFinite(params.id)) return fail("id required for remove");
		const index = current.findIndex((t) => t.id === params.id);
		if (index === -1) return fail(`task #${params.id} not found`);
		const [removed] = current.splice(index, 1);
		return {
			state: { todos: cloneTodos(current), nextId },
			details: { action, todos: current, nextId },
			message: `Removed task #${removed.id}: ${removed.text}\n${formatTaskList(current)}`,
		};
	}

	if (action === "clear") {
		const count = current.length;
		const fresh = emptyTaskState();
		return {
			state: fresh,
			details: { action, todos: [], nextId: fresh.nextId },
			message: count ? `Cleared ${count} task(s)` : "Task list already empty",
		};
	}

	return fail(`unknown action: ${action || "(missing)"}`);
}

function widgetIcon(status: TaskStatus, theme: TaskTheme, frame: number): string {
	if (status === "completed") return theme.fg("success", "✓");
	if (status === "in_progress")
		return theme.fg("accent", SPINNER_FRAMES[frame % SPINNER_FRAMES.length]);
	return theme.fg("dim", "○");
}

function widgetText(todo: TaskItem, theme: TaskTheme): string {
	if (todo.status === "completed") return theme.fg("dim", todo.text);
	if (todo.status === "in_progress") return theme.fg("text", todo.text);
	return theme.fg("muted", todo.text);
}

// Widget compacto sobre el editor: header con progreso + hasta 8 tareas.
export function renderTaskWidget(
	todos: readonly TaskItem[],
	theme: TaskTheme,
	frame = 0,
): string[] {
	if (todos.length === 0) return [];
	const lines = [
		`${theme.fg("accent", "Tasks")} ${theme.fg("muted", summaryLine(todos))}`,
	];
	const shown = todos.slice(0, 8);
	for (const todo of shown) {
		const icon = widgetIcon(todo.status, theme, frame);
		const id = theme.fg("accent", `#${todo.id}`);
		const text = widgetText(todo, theme);
		lines.push(`${icon} ${id} ${text}`);
	}
	if (todos.length > shown.length) {
		lines.push(theme.fg("dim", `… +${todos.length - shown.length} more`));
	}
	return lines;
}
