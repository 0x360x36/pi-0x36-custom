/**
 * network-ip — IPs del equipo: local → gateway → pública.
 *
 * - Comando /ip: consulta bajo demanda y notifica la cadena.
 * - El valor vivo está en el footer de tok-per-second, en la línea de tok/s
 *   a la izquierda (bajo la info de consumo) como
 *   `192.168.1.42 → 192.168.1.1 → 🇨🇱 1.2.3.4` (poll cada IP_POLL_MS, ver
 *   ./lib/network-ip.ts).
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	fetchExternalIp,
	formatNetworkChain,
	getGatewayIp,
	getLocalIp,
} from "./lib/network-ip.ts";

export default function (pi: ExtensionAPI) {
	pi.registerCommand("ip", {
		description: "IPs del equipo: local → gateway → pública — /ip",
		handler: async (_args, ctx) => {
			ctx.ui.notify("Consultando IPs…", "info");
			const localIp = getLocalIp();
			const gatewayIp = await getGatewayIp();
			try {
				const externalIp = await fetchExternalIp();
				ctx.ui.notify(
					formatNetworkChain({ localIp, gatewayIp, externalIp }),
					"info",
				);
			} catch (e) {
				const chain = formatNetworkChain({ localIp, gatewayIp, externalIp: null });
				ctx.ui.notify(
					`${chain} — no se pudo obtener la IP pública: ${e instanceof Error ? e.message : String(e)}`,
					"error",
				);
			}
		},
	});
}
