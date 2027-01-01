/**
 * Helpers puros para la extensión todo — estado de la lista de tareas,
 * acciones del tool, reconstrucción desde la rama de sesión y render del
 * widget sobre el editor. Sin dependencias de pi/typebox, testeable con
 * `node test/todo.test.ts`.
 */

export const TODO_WIDGET_KEY = "todo";
export const TODO_STATUSES = ["pending", "in_progress", "completed"] as const;
export type TodoStatus = (typeof TODO_STATUSES)[number];

export interface TodoItem {
	id: number;
	text: string;
	status: TodoStatus;
}

export interface TodoState {
	todos: TodoItem[];
	nextId: number;
}

export type TodoAction = "list" | "set" | "add" | "update" | "remove" | "clear";

export interface TodoItemInput {
	text: string;
	status?: TodoStatus;
}

export interface TodoParams {
	action: TodoAction;
	items?: Array<TodoItemInput | string>;
	text?: string;
	id?: number;
	status?: TodoStatus;
}

export interface TodoDetails {
	action: TodoAction | string;
	todos: TodoItem[];
	nextId: number;
	error?: string;
}

export interface TodoActionResult {
	state: TodoState;
	details: TodoDetails;
	message: string;
}

export interface TodoTheme {
	fg(color: string, text: string): string;
}

export function emptyTodoState(): TodoState {
	return { todos: [], nextId: 1 };
}

export function normalizeTodoStatus(value: unknown): TodoStatus | undefined {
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
export function normalizeTodoArgs(args: unknown): TodoParams {
	const raw = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
	const out: Record<string, unknown> = { ...raw };
	if (Array.isArray(raw.items)) {
		out.items = raw.items.map((item) => {
			if (typeof item === "string") return { text: item };
			if (item && typeof item === "object") {
				const obj = { ...(item as Record<string, unknown>) };
				if (typeof obj.status === "string") {
					const status = normalizeTodoStatus(obj.status);
					if (status) obj.status = status;
				}
				return obj;
			}
			return item;
		});
	}
	if (typeof raw.status === "string") {
		const status = normalizeTodoStatus(raw.status);
		if (status) out.status = status;
	}
	// SAFETY: out keeps the model's raw fields; applyTodoAction validates every field before use.
	return out as unknown as TodoParams;
}

function cloneTodos(todos: readonly TodoItem[]): TodoItem[] {
	return todos.map((todo) => ({ ...todo }));
}

function sanitizeTodoItem(raw: unknown): TodoItem | null {
	if (!raw || typeof raw !== "object") return null;
	const r = raw as Record<string, unknown>;
	if (typeof r.id !== "number" || !Number.isFinite(r.id)) return null;
	const id = Math.floor(r.id);
	if (id < 1) return null;
	if (typeof r.text !== "string") return null;
	const status = normalizeTodoStatus(r.status) ?? "pending";
	return { id, text: r.text, status };
}

// La rama guarda cada resultado del tool con el snapshot completo en details;
// el último resultado del branch reconstruye el estado exacto de ese punto.
export function reconstructTodoState(entries: readonly unknown[]): TodoState {
	let state = emptyTodoState();
	for (const entry of entries) {
		if (!entry || typeof entry !== "object") continue;
		const e = entry as { type?: unknown; message?: unknown };
		if (e.type !== "message" || !e.message || typeof e.message !== "object") continue;
		const msg = e.message as { role?: unknown; toolName?: unknown; details?: unknown };
		if (msg.role !== "toolResult" || msg.toolName !== "todo") continue;
		const details = msg.details as Partial<TodoDetails> | undefined;
		if (!details || !Array.isArray(details.todos)) continue;
		const todos = details.todos.map(sanitizeTodoItem).filter((t): t is TodoItem => t !== null);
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

export function formatTodoList(todos: readonly TodoItem[]): string {
	if (todos.length === 0) return "No todos";
	return todos.map((todo) => `#${todo.id} [${todo.status}] ${todo.text}`).join("\n");
}

function summaryLine(todos: readonly TodoItem[]): string {
	const done = todos.filter((todo) => todo.status === "completed").length;
	return `${done}/${todos.length} completed`;
}

function rawItemText(raw: TodoItemInput | string | undefined): string {
	if (typeof raw === "string") return raw.trim();
	if (raw && typeof raw === "object" && typeof raw.text === "string") return raw.text.trim();
	return "";
}

export function applyTodoAction(state: TodoState, params: TodoParams): TodoActionResult {
	const action = String(params?.action ?? "");
	const current = cloneTodos(state.todos);
	const nextId = Number.isFinite(state.nextId) && state.nextId > 0 ? Math.floor(state.nextId) : 1;

	const fail = (error: string): TodoActionResult => {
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
			message: formatTodoList(snapshot),
		};
	}

	if (action === "set") {
		if (!Array.isArray(params.items)) return fail("items array required for set");
		const parsed: TodoItem[] = [];
		for (let i = 0; i < params.items.length; i++) {
			const raw = params.items[i];
			const text = rawItemText(raw);
			if (!text) return fail(`item ${i + 1} needs non-empty text`);
			const rawStatus =
				raw && typeof raw === "object" ? (raw as { status?: unknown }).status : undefined;
			const status = rawStatus === undefined ? "pending" : normalizeTodoStatus(rawStatus);
			if (!status) return fail(`item ${i + 1} has invalid status: ${String(rawStatus)}`);
			parsed.push({ id: i + 1, text, status });
		}
		const newNextId = parsed.length + 1;
		const message = parsed.length
			? `Todo list set (${summaryLine(parsed)}):\n${formatTodoList(parsed)}`
			: "Todo list cleared";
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
			params.status === undefined ? "pending" : normalizeTodoStatus(params.status);
		if (!status) return fail(`invalid status: ${String(params.status)}`);
		const item: TodoItem = { id: nextId, text, status };
		const todos = [...current, item];
		const newNextId = nextId + 1;
		return {
			state: { todos: cloneTodos(todos), nextId: newNextId },
			details: { action, todos, nextId: newNextId },
			message: `Added todo #${item.id} [${item.status}]: ${item.text}\n${formatTodoList(todos)}`,
		};
	}

	if (action === "update") {
		if (typeof params.id !== "number" || !Number.isFinite(params.id)) return fail("id required for update");
		const todo = current.find((t) => t.id === params.id);
		if (!todo) return fail(`todo #${params.id} not found`);
		const hasText = typeof params.text === "string" && params.text.trim().length > 0;
		const hasStatus = params.status !== undefined;
		if (!hasText && !hasStatus) return fail("text or status required for update");
		if (hasStatus) {
			const status = normalizeTodoStatus(params.status);
			if (!status) return fail(`invalid status: ${String(params.status)}`);
			todo.status = status;
		}
		if (hasText) todo.text = (params.text as string).trim();
		return {
			state: { todos: cloneTodos(current), nextId },
			details: { action, todos: current, nextId },
			message: `Updated todo #${todo.id} [${todo.status}]: ${todo.text}\n${formatTodoList(current)}`,
		};
	}

	if (action === "remove") {
		if (typeof params.id !== "number" || !Number.isFinite(params.id)) return fail("id required for remove");
		const index = current.findIndex((t) => t.id === params.id);
		if (index === -1) return fail(`todo #${params.id} not found`);
		const [removed] = current.splice(index, 1);
		return {
			state: { todos: cloneTodos(current), nextId },
			details: { action, todos: current, nextId },
			message: `Removed todo #${removed.id}: ${removed.text}\n${formatTodoList(current)}`,
		};
	}

	if (action === "clear") {
		const count = current.length;
		const fresh = emptyTodoState();
		return {
			state: fresh,
			details: { action, todos: [], nextId: fresh.nextId },
			message: count ? `Cleared ${count} todo(s)` : "Todo list already empty",
		};
	}

	return fail(`unknown action: ${action || "(missing)"}`);
}

function widgetIcon(status: TodoStatus, theme: TodoTheme): string {
	if (status === "completed") return theme.fg("success", "✓");
	if (status === "in_progress") return theme.fg("accent", "◐");
	return theme.fg("dim", "○");
}

function widgetText(todo: TodoItem, theme: TodoTheme): string {
	if (todo.status === "completed") return theme.fg("dim", todo.text);
	if (todo.status === "in_progress") return theme.fg("text", todo.text);
	return theme.fg("muted", todo.text);
}

// Widget compacto sobre el editor: header con progreso + hasta 8 tareas.
export function renderTodoWidget(todos: readonly TodoItem[], theme: TodoTheme): string[] {
	if (todos.length === 0) return [];
	const lines = [
		`${theme.fg("accent", "📋 Todo")} ${theme.fg("muted", summaryLine(todos))}`,
	];
	const shown = todos.slice(0, 8);
	for (const todo of shown) {
		const icon = widgetIcon(todo.status, theme);
		const id = theme.fg("accent", `#${todo.id}`);
		const text = widgetText(todo, theme);
		lines.push(`${icon} ${id} ${text}`);
	}
	if (todos.length > shown.length) {
		lines.push(theme.fg("dim", `… +${todos.length - shown.length} more`));
	}
	return lines;
}
