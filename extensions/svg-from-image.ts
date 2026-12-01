/**
 * svg-from-image — convierte una imagen local en SVG con el modelo
 * markldn/Unlimited-SVG (llama.cpp, endpoint /v1 compatible OpenAI).
 *
 * - Tool `svg_from_image` para que el LLM lo use.
 * - Comando `/svg <imagen>` para el usuario; escribe `<imagen>.svg` al lado.
 *
 * Variables: `SVG_BASE_URL` (default http://localhost:1337/v1) y `SVG_MODEL`
 * (default markldn/Unlimited-SVG-GGUF:Q8_0).
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readFile, writeFile } from "node:fs/promises";
import { extname, resolve } from "node:path";

export const DEFAULT_BASE_URL = "http://localhost:1337/v1";
export const DEFAULT_MODEL = "markldn/Unlimited-SVG-GGUF:Q8_0";
export const PROMPT = "SVG:";

// ponytail: firma por magic bytes en vez de extensión; PNG/JPEG/GIF/WebP, que es lo que decodifica llama.cpp.
export function sniffMime(bytes: Uint8Array): string {
	const at = (i: number) => bytes[i];
	if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return "image/png";
	if (at(0) === 0xff && at(1) === 0xd8) return "image/jpeg";
	if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46) return "image/gif";
	if (at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46) return "image/webp";
	throw new Error("Formato de imagen no soportado (usa PNG, JPEG, GIF o WebP).");
}

export function extractSvg(text: string): string | null {
	const match = text.match(/<svg\b[\s\S]*?<\/svg>/i);
	return match ? match[0].trim() : null;
}

export interface SvgOptions {
	baseUrl?: string;
	model?: string;
	signal?: AbortSignal;
	fetchImpl?: typeof fetch;
}

/** Lee `imagePath`, pide el SVG al modelo y lo escribe en `<imagePath>.svg`. */
export async function imageToSvg(imagePath: string, opts: SvgOptions = {}): Promise<{ svg: string; path: string }> {
	const bytes = await readFile(imagePath);
	const mime = sniffMime(bytes);
	const baseUrl = (opts.baseUrl?.trim() || process.env.SVG_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, "");
	const model = opts.model?.trim() || process.env.SVG_MODEL?.trim() || DEFAULT_MODEL;
	const res = await (opts.fetchImpl ?? fetch)(`${baseUrl}/chat/completions`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		signal: opts.signal,
		body: JSON.stringify({
			model,
			messages: [
				{
					role: "user",
					content: [
						{ type: "image_url", image_url: { url: `data:${mime};base64,${bytes.toString("base64")}` } },
						{ type: "text", text: PROMPT },
					],
				},
			],
			temperature: 0,
			max_tokens: 16384,
		}),
	});
	const raw = await res.text();
	if (!res.ok) throw new Error(`HTTP ${res.status} — ${raw.slice(0, 300)}`);
	const content = JSON.parse(raw)?.choices?.[0]?.message?.content;
	const text = typeof content === "string" ? content : Array.isArray(content) ? content.map((p) => p?.text ?? "").join("") : "";
	const svg = extractSvg(text);
	if (!svg) throw new Error(`el modelo no devolvió <svg>…</svg> (${text.slice(0, 120) || "respuesta vacía"})`);
	const path = `${imagePath.slice(0, imagePath.length - extname(imagePath).length)}.svg`;
	await writeFile(path, `${svg}\n`);
	return { svg, path };
}

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "svg_from_image",
		label: "SVG from image",
		description:
			"Convierte una imagen local (PNG, JPEG, GIF o WebP) en un SVG vectorial con el modelo Unlimited-SVG. Devuelve la ruta del .svg generado. Úsalo cuando el usuario pida vectorizar una imagen.",
		parameters: {
			type: "object",
			properties: {
				path: { type: "string", description: "Ruta de la imagen (relativa al cwd o absoluta)." },
			},
			required: ["path"],
			additionalProperties: false,
		} as never,
		async execute(_id, params, signal, _onUpdate, ctx) {
			const cwd = (ctx as ExtensionContext | undefined)?.cwd ?? process.cwd();
			const target = resolve(cwd, params.path);
			const { path, svg } = await imageToSvg(target, { signal });
			return {
				content: [{ type: "text", text: `SVG generado: ${path} (${svg.length} bytes)` }],
				details: { path, bytes: svg.length },
			};
		},
	});

	pi.registerCommand("svg", {
		description: "Vectoriza una imagen a SVG: /svg <imagen> — escribe <imagen>.svg al lado",
		handler: async (raw, ctx) => {
			const src = raw.trim().replace(/^"|"$/g, "");
			if (!src) {
				ctx.ui.notify("Uso: /svg <imagen> (PNG, JPEG, GIF o WebP)", "warning");
				return;
			}
			ctx.ui.notify("Generando SVG…", "info");
			try {
				const { path, svg } = await imageToSvg(resolve(ctx.cwd, src), { signal: ctx.signal });
				ctx.ui.notify(`SVG generado: ${path} (${svg.length} bytes)`, "info");
			} catch (e) {
				ctx.ui.notify(`SVG: ${e instanceof Error ? e.message : String(e)}`, "error");
			}
		},
	});
}
