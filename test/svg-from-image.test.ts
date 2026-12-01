import assert from "node:assert";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_BASE_URL, DEFAULT_MODEL, extractSvg, sniffMime } from "../extensions/svg-from-image.ts";

// bytes mínimos: solo cabeceras de mime
const bytes = (...b: number[]) => { const a = new Uint8Array(b.length); b.forEach((v, i) => (a[i] = v)); return a; };
assert.equal(sniffMime(bytes(0x89, 0x50, 0x4e, 0x47)), "image/png");
assert.equal(sniffMime(bytes(0xff, 0xd8)), "image/jpeg");
assert.equal(sniffMime(bytes(0x47, 0x49, 0x46)), "image/gif");
assert.equal(sniffMime(bytes(0x52, 0x49, 0x46, 0x46)), "image/webp");
assert.throws(() => sniffMime(bytes(0, 1, 2)), /no soportado/);

// extractSvg — recorta ruido del modelo y es case-insensitive
assert.equal(extractSvg("ruido\n<svg xmlns=\"x\"><g/></svg>\nfin"), '<svg xmlns="x"><g/></svg>');
assert.equal(extractSvg('<SVG><g/></SVG>'), '<SVG><g/></SVG>');
assert.equal(extractSvg("sin svg"), null);

// Wiring: /svg registra comando + tool y escribe `.svg` (fetch falso, sin red)
const temp = mkdtempSync(join(tmpdir(), "pi-svg-"));
const png = join(temp, "dot.png");
writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]));
try {
	const tools: Record<string, any> = {};
	const commands: Record<string, any> = {};
	const svgResp = "  \n<svg xmlns=\"http://www.w3.org/2000/svg\"><circle r=\"1\"/></svg>";
	(globalThis as any).fetch = async () => new Response(JSON.stringify({ choices: [{ message: { content: svgResp } }] }), { status: 200 });
	process.env.SVG_BASE_URL = "";
	process.env.SVG_MODEL = "";
	const mod = await import("../extensions/svg-from-image.ts");
	mod.default({
		registerTool: (t: any) => { tools[t.name] = t; },
		registerCommand: (n: string, c: any) => { commands[n] = c; },
	} as any);
	assert.deepEqual(Object.keys(tools), ["svg_from_image"]);
	assert.deepEqual(Object.keys(commands), ["svg"]);

	const notify: string[] = [];
	const ctx = { cwd: temp, ui: { notify: (m: string) => notify.push(m) }, signal: undefined };
	await commands.svg.handler("dot.png", ctx);
	const out = readFileSync(join(temp, "dot.svg"), "utf8");
	assert.equal(out.trim(), '<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>');
	assert.ok(notify.some((m) => m.includes("dot.svg")), "notify con la ruta");

	const res = await tools.svg_from_image.execute("t", { path: "dot.png" }, undefined, undefined, ctx);
	assert.equal(res.details.path, join(temp, "dot.svg"));
	assert.match(res.content[0].text, /SVG generado: .*dot\.svg/);

	// error de red → notify de error, sin throw
	(globalThis as any).fetch = async () => new Response("boom", { status: 500 });
	await commands.svg.handler("dot.png", ctx);
	assert.ok(notify.some((m) => m.includes("HTTP 500")), "notify con el error");

	// .env vacío usa defaults
	delete process.env.SVG_BASE_URL;
	delete process.env.SVG_MODEL;
	assert.equal(DEFAULT_BASE_URL, "http://localhost:1337/v1");
	assert.equal(DEFAULT_MODEL, "markldn/Unlimited-SVG-GGUF:Q8_0");
} finally {
	rmSync(temp, { recursive: true, force: true });
}

console.log("svg-from-image: all checks passed");
