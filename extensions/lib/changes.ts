/**
 * Helpers puros para /diff: diff de líneas entre el baseline de un archivo
 * y su contenido actual, y formato del reporte final.
 */

import { isAbsolute, relative } from "node:path";

export type LineStats = { additions: number; deletions: number };

export type ChangeEntry = LineStats & { path: string };

function splitLines(text: string | null): string[] {
	if (!text) return [];
	const lines = text.replace(/\r\n?/g, "\n").split("\n");
	if (lines.at(-1) === "") lines.pop();
	return lines;
}

// Myers O(ND) sobre líneas; devuelve la distancia de edición (del+ins).
// shortcut: se corta a 4000 pasos y cae a líneas comunes sin orden, para no
// colgar la TUI con reescrituras enormes.
const MYERS_MAX_D = 4_000;

function editDistance(a: string[], b: string[]): number {
	const n = a.length;
	const m = b.length;
	const max = n + m;
	const offset = max;
	const v = new Int32Array(2 * max + 2);
	const limit = Math.min(max, MYERS_MAX_D);
	for (let d = 0; d <= limit; d++) {
		for (let k = -d; k <= d; k += 2) {
			let x: number;
			if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
				x = v[offset + k + 1];
			} else {
				x = v[offset + k - 1] + 1;
			}
			let y = x - k;
			while (x < n && y < m && a[x] === b[y]) {
				x++;
				y++;
			}
			v[offset + k] = x;
			if (x >= n && y >= m) return d;
		}
	}
	const counts = new Map<string, number>();
	for (const line of a) counts.set(line, (counts.get(line) ?? 0) + 1);
	let common = 0;
	for (const line of b) {
		const c = counts.get(line) ?? 0;
		if (c > 0) {
			common++;
			counts.set(line, c - 1);
		}
	}
	return n + m - 2 * common;
}

/**
 * Líneas añadidas/eliminadas entre `before` y `after`.
 * `null` representa un archivo inexistente (alta o baja completa).
 */
export function diffLineStats(before: string | null, after: string | null): LineStats {
	const a = splitLines(before);
	const b = splitLines(after);
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start++;
	let endA = a.length;
	let endB = b.length;
	while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
		endA--;
		endB--;
	}
	const x = a.slice(start, endA);
	const y = b.slice(start, endB);
	if (x.length === 0) return { additions: y.length, deletions: 0 };
	if (y.length === 0) return { additions: 0, deletions: x.length };
	const common = (x.length + y.length - editDistance(x, y)) / 2;
	return { additions: y.length - common, deletions: x.length - common };
}

function displayPath(file: string, cwd?: string): string {
	if (!cwd) return file;
	const rel = relative(cwd, file);
	return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel : file;
}

/**
 * Texto para el widget de /diff (una línea por archivo).
 * `fg` opcional pinta las cifras: `success` (verde) para +N y `error` (rojo) para -M.
 */
export function formatChangesReport(
	entries: ChangeEntry[],
	cwd?: string,
	fg?: (color: "success" | "error", text: string) => string,
): string {
	const changed = entries
		.filter((e) => e.additions > 0 || e.deletions > 0)
		.map((e) => ({ ...e, label: displayPath(e.path, cwd) }))
		.sort((a, b) => a.label.localeCompare(b.label));
	if (changed.length === 0) return "Sin cambios en archivos modificados durante la sesión.";
	const paint = fg ?? ((_color: "success" | "error", text: string) => text);
	let additions = 0;
	let deletions = 0;
	for (const entry of changed) {
		additions += entry.additions;
		deletions += entry.deletions;
	}
	const lines = [`Archivos modificados en la sesión (${changed.length}):`];
	for (const entry of changed) {
		lines.push(
			`  ${entry.label}  ${paint("success", `+${entry.additions}`)} ${paint("error", `-${entry.deletions}`)}`,
		);
	}
	lines.push(`Total: ${paint("success", `+${additions}`)} ${paint("error", `-${deletions}`)} líneas`);
	return lines.join("\n");
}
