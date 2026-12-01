// E2E real: llama.cpp en SVG_BASE_URL (default http://localhost:1337/v1) debe
// devolver un SVG para un PNG generado aquí. Requiere el modelo cargado.
import assert from "node:assert";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import zlib from "node:zlib";
import { DEFAULT_BASE_URL, DEFAULT_MODEL } from "../extensions/svg-from-image.ts";

const chunk = (type: string, data: Buffer) => {
	const head = Buffer.alloc(8);
	head.writeUInt32BE(data.length, 0);
	head.write(type, 4, "ascii");
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 0);
	return Buffer.concat([head, data, crc]);
};

function pngRedCircle(size: number, radius: number): Buffer {
	const rows = Buffer.alloc((1 + size * 3) * size);
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			const dx = x - size / 2;
			const dy = y - size / 2;
			const red = dx * dx + dy * dy <= radius * radius;
			rows.set(red ? [255, 0, 0] : [255, 255, 255], y * (1 + size * 3) + 1 + x * 3);
		}
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(size, 0);
	ihdr.writeUInt32BE(size, 4);
	ihdr.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk("IHDR", ihdr),
		chunk("IDAT", zlib.deflateSync(rows)),
		chunk("IEND", Buffer.alloc(0)),
	]);
}

const temp = mkdtempSync(join(tmpdir(), "pi-svg-e2e-"));
try {
	const baseUrl = process.env.SVG_BASE_URL?.trim() || DEFAULT_BASE_URL;
	const model = process.env.SVG_MODEL?.trim() || DEFAULT_MODEL;
	const models = await fetch(`${baseUrl}/models`).catch(() => null);
	assert.ok(models?.ok, `servidor no accesible en ${baseUrl} (¿llama-server con ${model}?)`);
	const listed = (await models.json()).data?.map((m: any) => m.id) ?? [];
	assert.ok(listed.includes(model), `modelo no listado en ${baseUrl}: ${listed.join(", ")}`);

	const image = join(temp, "e2e-red-circle.png");
	const svgPath = image.replace(/\.png$/, ".svg");
	writeFileSync(image, pngRedCircle(256, 90));

	// Wiring real de la extensión, fetch real contra el endpoint
	const tools: Record<string, any> = {};
	const commands: Record<string, any> = {};
	const mod = await import("../extensions/svg-from-image.ts");
	mod.default({
		registerTool: (t: any) => { tools[t.name] = t; },
		registerCommand: (n: string, c: any) => { commands[n] = c; },
	} as any);

	const notify: string[] = [];
	const ctx = { cwd: temp, ui: { notify: (m: string) => notify.push(m) }, signal: undefined };

	const started = Date.now();
	await commands.svg.handler("e2e-red-circle.png", ctx);
	const svg = readFileSync(svgPath, "utf8");
	const elapsed = Date.now() - started;
	assert.match(svg, /^\s*<svg\b/i, "salida no empieza por <svg>");
	assert.match(svg, /<\/svg>\s*$/, "salida no cierra </svg>");
	assert.ok(svg.length > 100, `SVG demasiado corto: ${svg.length} bytes`);
	// el círculo rojo debe aparecer como color rojo (f00, ff0000, red…) y alguna forma
	assert.match(svg, /(fill="#(?:f00|ff0000|red)"|stroke="#(?:f00|ff0000|red)")/i, `sin rojo en el SVG:\n${svg.slice(0, 400)}`);
	assert.match(svg, /<(path|circle|ellipse|rect)\b/i, "sin formas vectoriales");

	const tool = await tools.svg_from_image.execute("e2e", { path: "e2e-red-circle.png" }, undefined, undefined, ctx);
	assert.equal(tool.details.path, svgPath);

	console.log(`svg-from-image e2e: ok (${svg.length} bytes, ${elapsed} ms, ${baseUrl}, ${model})`);
	console.log(svg.split("\n").slice(0, 12).join("\n"));
} finally {
	rmSync(temp, { recursive: true, force: true });
}
