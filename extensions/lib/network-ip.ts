/**
 * network-ip — IPs del equipo: local → gateway → pública.
 * Helpers puros + stdlib (Node >= 22), sin deps.
 * El render vive en el footer de tok-per-second (cadena con bandera del país)
 * y el comando /ip en extensions/network-ip.ts.
 *
 * ponytail: un solo proveedor (ip-api.com) porque es el único gratis que da
 * país en el mismo request; si algún día molesta el límite de 45 req/min,
 * añadir un fallback y parsear cada formato por su cuenta.
 */

import { execFile } from "node:child_process";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { promisify } from "node:util";

export const IP_POLL_MS = 300_000; // 5 min — las IPs cambian poco
export const IP_TIMEOUT_MS = 5000;
export const IP_PROVIDER =
	"http://ip-api.com/json/?fields=status,countryCode,query";

export type FetchLike = (
	url: string,
	init?: { signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export type IpInfo = { ip: string; countryCode: string | null };
export type NetworkChain = {
	localIp: string | null;
	gatewayIp: string | null;
	externalIp: IpInfo | null;
};

// ponytail: solo acepta una IP literal (isIP), así una página HTML de error no pasa.
export function parseIp(body: string): string | null {
	const t = body.trim();
	return isIP(t) ? t : null;
}

// 'CL' -> 🇨🇱 (par de regional indicators, U+1F1E6 + offset de la letra).
export function flagEmoji(countryCode: string | null): string | null {
	if (!countryCode || !/^[A-Za-z]{2}$/.test(countryCode)) return null;
	const base = 0x1f1e6;
	const upper = countryCode.toUpperCase();
	return (
		String.fromCodePoint(base + upper.charCodeAt(0) - 65) +
		String.fromCodePoint(base + upper.charCodeAt(1) - 65)
	);
}

// JSON de ip-api; devuelve null si no es una IP válida (HTML, error, etc.).
export function parseIpInfo(body: string): IpInfo | null {
	let data: unknown;
	try {
		data = JSON.parse(body);
	} catch {
		return null;
	}
	if (typeof data !== "object" || data === null) return null;
	const { status, query, countryCode } = data as Record<string, unknown>;
	if (status !== "success") return null;
	const ip = typeof query === "string" ? parseIp(query) : null;
	if (!ip) return null;
	const cc = typeof countryCode === "string" ? countryCode : null;
	return { ip, countryCode: cc && /^[A-Za-z]{2}$/.test(cc) ? cc.toUpperCase() : null };
}

export async function fetchExternalIp(
	f: FetchLike = fetch,
	url: string = IP_PROVIDER,
	timeoutMs: number = IP_TIMEOUT_MS,
): Promise<IpInfo> {
	const res = await f(url, { signal: AbortSignal.timeout(timeoutMs) });
	if (!res.ok) throw new Error(`HTTP ${res.status}`);
	const info = parseIpInfo(await res.text());
	if (!info) throw new Error("respuesta no es una IP con país");
	return info;
}

type Interfaces = ReturnType<typeof networkInterfaces>;

/**
 * IP local IPv4 no interna. Prefiere interfaces físicas (en/eth/wl) sobre
 * utun/tun/docker/bridge para no devolver la IP de una VPN o contenedor.
 */
export function getLocalIp(ifaces: Interfaces = networkInterfaces()): string | null {
	let fallback: string | null = null;
	const preferred = /^(en|eth|wl|wlan|wi-?fi)/i;
	for (const [name, addrs] of Object.entries(ifaces)) {
		const addr = (addrs ?? []).find(
			(a) => a.family === "IPv4" && !a.internal && isIP(a.address) === 4,
		)?.address;
		if (!addr) continue;
		if (preferred.test(name)) return addr;
		fallback ??= addr;
	}
	return fallback;
}

export function parseDarwinDefaultGateway(stdout: string): string | null {
	const m = stdout.match(/^\s*gateway:\s*(\S+)/m);
	return m ? parseIp(m[1]) : null;
}

export function parseLinuxDefaultGateway(stdout: string): string | null {
	const m = stdout.match(/\bdefault\s+via\s+(\S+)/);
	return m ? parseIp(m[1]) : null;
}

export function parseWindowsDefaultGateway(stdout: string): string | null {
	for (const line of stdout.split(/\r?\n/)) {
		const m = line.trim().match(/^0\.0\.0\.0\s+0\.0\.0\.0\s+(\S+)\s+/);
		if (!m) continue;
		const ip = parseIp(m[1]);
		if (ip) return ip;
	}
	return null;
}

export type RunCmd = (cmd: string, args: string[]) => Promise<string>;
const execFileAsync = promisify(execFile);
const defaultRun: RunCmd = async (cmd, args) => {
	const { stdout } = await execFileAsync(cmd, args, {
		encoding: "utf8",
		timeout: 2000,
	});
	return stdout;
};

/** IP del gateway por defecto del sistema; null si no se pudo determinar. */
export async function getGatewayIp(
	platform: NodeJS.Platform = process.platform,
	run: RunCmd = defaultRun,
): Promise<string | null> {
	try {
		if (platform === "darwin") {
			return parseDarwinDefaultGateway(await run("route", ["-n", "get", "default"]));
		}
		if (platform === "linux") {
			return parseLinuxDefaultGateway(await run("ip", ["route", "show", "default"]));
		}
		if (platform === "win32") {
			return parseWindowsDefaultGateway(await run("route", ["print", "-4", "0.0.0.0"]));
		}
	} catch {
		// sin comando/permiso: la cadena mostrará ? en el gateway
	}
	return null;
}

/**
 * Texto de la cadena local → gateway → externa. Usa `?` si falta un tramo
 * y bandera del país en la externa (🌐 si el proveedor no dio país).
 */
export function formatNetworkChain(chain: NetworkChain): string {
	const local = chain.localIp ?? "?";
	const gateway = chain.gatewayIp ?? "?";
	const external = chain.externalIp
		? `${flagEmoji(chain.externalIp.countryCode) ?? "🌐"} ${chain.externalIp.ip}`
		: "?";
	return `${local} → ${gateway} → ${external}`;
}
