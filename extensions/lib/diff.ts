/**
 * Helpers para /diff: cambios del repositorio completo contra HEAD
 * (staged + unstaged + untracked), diff de líneas y formato del reporte.
 */

import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { promisify } from "node:util";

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
	if (changed.length === 0) return "Sin cambios en el repositorio.";
	const paint = fg ?? ((_color: "success" | "error", text: string) => text);
	let additions = 0;
	let deletions = 0;
	for (const entry of changed) {
		additions += entry.additions;
		deletions += entry.deletions;
	}
	const lines = [`Archivos modificados en el repositorio (${changed.length}):`];
	for (const entry of changed) {
		lines.push(
			`  ${entry.label}  ${paint("success", `+${entry.additions}`)} ${paint("error", `-${entry.deletions}`)}`,
		);
	}
	lines.push(`Total: ${paint("success", `+${additions}`)} ${paint("error", `-${deletions}`)} líneas`);
	return lines.join("\n");
}


const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const runGit = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<string | null> {
	try {
		const { stdout } = await runGit("git", ["-C", cwd, ...args], {
			encoding: "utf8",
			maxBuffer: 10 * 1024 * 1024,
		});
		return stdout;
	} catch {
		return null;
	}
}

/** Parsea `git diff --numstat -z --no-renames`; `-` (binario) cuenta como 0. */
export function parseNumstatZ(stdout: string, root: string): ChangeEntry[] {
	const entries: ChangeEntry[] = [];
	for (const record of stdout.split("\0")) {
		if (!record) continue;
		const t1 = record.indexOf("\t");
		const t2 = record.indexOf("\t", t1 + 1);
		if (t1 < 0 || t2 < 0) continue;
		const path = record.slice(t2 + 1);
		if (!path) continue;
		const addRaw = record.slice(0, t1);
		const delRaw = record.slice(t1 + 1, t2);
		const additions = addRaw === "-" ? 0 : Number(addRaw) || 0;
		const deletions = delRaw === "-" ? 0 : Number(delRaw) || 0;
		if (additions || deletions) {
			entries.push({ path: resolve(root, path), additions, deletions });
		}
	}
	return entries;
}

// Cuenta líneas de un untracked en streaming; null si es binario (NUL) o ilegible.
function countUntrackedLines(path: string): Promise<number | null> {
	return new Promise((resolve) => {
		let lines = 0;
		let hasBytes = false;
		let prev = -1;
		let settled = false;
		const done = (value: number | null) => {
			if (settled) return;
			settled = true;
			resolve(value);
		};
		const stream = createReadStream(path);
		stream.on("data", (chunk: Buffer | string) => {
			const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
			if (!buf.length) return;
			if (buf.includes(0)) {
				stream.destroy();
				done(null);
				return;
			}
			hasBytes = true;
			for (const byte of buf) {
				if (byte === 0x0a) {
					if (prev !== 0x0d) lines++;
				} else if (byte === 0x0d) {
					lines++;
				}
				prev = byte;
			}
		});
		stream.on("end", () => {
			if (!hasBytes) return done(0);
			const trailingBreak = prev === 0x0a || prev === 0x0d;
			done(lines + (trailingBreak ? 0 : 1));
		});
		stream.on("error", () => done(null));
	});
}

/**
 * Todos los cambios del repo en `cwd`: tracked (staged+unstaged) contra HEAD
 * y archivos untracked (sin ignorados), con +N -M por archivo.
 */
export async function collectRepoChanges(cwd: string): Promise<ChangeEntry[]> {
	const top = await git(cwd, ["rev-parse", "--show-toplevel"]);
	if (!top) return [];
	const root = top.trim();
	if (!root) return [];
	const head = await git(root, ["rev-parse", "--verify", "HEAD"]);
	const base = head?.trim() || EMPTY_TREE;
	const numstat = await git(root, [
		"diff",
		"--numstat",
		"-z",
		"--no-renames",
		base,
		"--",
	]);
	const entries = numstat ? parseNumstatZ(numstat, root) : [];

	const untracked = await git(root, [
		"ls-files",
		"--others",
		"--exclude-standard",
		"-z",
	]);
	if (untracked) {
		for (const rel of untracked.split("\0")) {
			if (!rel) continue;
			const path = resolve(root, rel);
			const lines = await countUntrackedLines(path);
			if (lines) entries.push({ path, additions: lines, deletions: 0 });
		}
	}
	return entries;
}
