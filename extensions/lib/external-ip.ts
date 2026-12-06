/**
 * IP pública del equipo — helpers puros y fetch stdlib (Node >= 22), sin deps.
 * El render vive en el footer de tok-per-second (bandera del país + IP) y el
 * comando /ip en extensions/external-ip.ts.
 *
 * ponytail: un solo proveedor (ip-api.com) porque es el único gratis que da
 * país en el mismo request; si algún día molesta el límite de 45 req/min,
 * añadir un fallback y parsear cada formato por su cuenta.
 */

import { isIP } from "node:net";

export const IP_POLL_MS = 300_000; // 5 min — la IP pública cambia poco
export const IP_TIMEOUT_MS = 5000;
export const IP_PROVIDER =
	"http://ip-api.com/json/?fields=status,countryCode,query";

export type FetchLike = (
	url: string,
	init?: { signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export type IpInfo = { ip: string; countryCode: string | null };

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
