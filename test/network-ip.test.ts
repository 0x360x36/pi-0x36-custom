import assert from "node:assert";
import {
	fetchExternalIp,
	flagEmoji,
	formatNetworkChain,
	getGatewayIp,
	getLocalIp,
	IP_PROVIDER,
	parseDarwinDefaultGateway,
	parseIp,
	parseIpInfo,
	parseLinuxDefaultGateway,
	parseWindowsDefaultGateway,
	type FetchLike,
} from "../extensions/lib/network-ip.ts";

// parseIp — IPv4/IPv6 con espacios/saltos; rechaza HTML/basura
assert.equal(parseIp("203.0.113.7\n"), "203.0.113.7");
assert.equal(parseIp("  1.1.1.1  "), "1.1.1.1");
assert.equal(parseIp("2001:db8::1"), "2001:db8::1");
assert.equal(parseIp(""), null);
assert.equal(parseIp("999.1.1.1"), null);
assert.equal(parseIp("<html>nginx</html>"), null);

// flagEmoji — dos regional indicators; sin país válido devuelve null
assert.equal(flagEmoji("CL"), "🇨🇱");
assert.equal(flagEmoji("cl"), "🇨🇱");
assert.equal(flagEmoji(null), null);
assert.equal(flagEmoji(""), null);
assert.equal(flagEmoji("X"), null);
assert.equal(flagEmoji("CHL"), null);

// parseIpInfo — éxito / fallo / sin país / basura
assert.deepEqual(
	parseIpInfo('{"status":"success","countryCode":"CL","query":"191.113.62.35"}'),
	{ ip: "191.113.62.35", countryCode: "CL" },
);
assert.deepEqual(
	parseIpInfo('{"status":"success","countryCode":null,"query":"2001:db8::1"}'),
	{ ip: "2001:db8::1", countryCode: null },
);
assert.equal(parseIpInfo('{"status":"fail","message":"private range"}'), null);
assert.equal(parseIpInfo('{"status":"success","query":"not-an-ip"}'), null);
assert.equal(parseIpInfo("<html>nginx</html>"), null);
assert.equal(parseIpInfo("null"), null);

// fetchExternalIp — 503 y JSON inválido → throw (fetch falso, sin red)
const boom: FetchLike = async () => ({ ok: false, status: 503, text: async () => "" });
await assert.rejects(() => fetchExternalIp(boom));
await assert.rejects(() =>
	fetchExternalIp(async () => ({ ok: true, status: 200, text: async () => "<html>" })),
);

// ip + país en el mismo request; la URL consultada es la del proveedor
const calls: string[] = [];
const fake: FetchLike = (url) => {
	calls.push(url);
	return Promise.resolve({
		ok: true,
		status: 200,
		text: async () => '{"status":"success","countryCode":"CL","query":"198.51.100.9"}',
	});
};
assert.deepEqual(await fetchExternalIp(fake), { ip: "198.51.100.9", countryCode: "CL" });
assert.deepEqual(calls, [IP_PROVIDER]);

// getLocalIp — IPv4 no interna; prefiere en/eth/wl sobre VPN/docker
const iface = (address: string, internal = false) => [
	{ address, family: "IPv4", internal },
];
assert.equal(
	getLocalIp({
		lo0: iface("127.0.0.1", true),
		utun0: iface("10.8.0.2"),
		en0: iface("192.168.1.42"),
		docker0: iface("172.17.0.1"),
	} as never),
	"192.168.1.42",
);
assert.equal(
	getLocalIp({
		utun0: iface("10.8.0.2"),
		docker0: iface("172.17.0.1"),
	} as never),
	"10.8.0.2",
);
assert.equal(
	getLocalIp({ eth0: [{ address: "2001:db8::1", family: "IPv6", internal: false }] } as never),
	null,
);

// gateways por plataforma — parseo puro + runner inyectado
assert.equal(
	parseDarwinDefaultGateway("   route to: default\n    gateway: 192.168.1.1\n    interface: en0\n"),
	"192.168.1.1",
);
assert.equal(parseDarwinDefaultGateway("gateway: not-an-ip\n"), null);
assert.equal(
	parseLinuxDefaultGateway("default via 10.0.0.1 dev eth0 proto dhcp metric 100\n"),
	"10.0.0.1",
);
assert.equal(parseLinuxDefaultGateway("default dev eth0\n"), null);
assert.equal(
	parseWindowsDefaultGateway(
		"          0.0.0.0          0.0.0.0       192.168.1.254    192.168.1.42     25\n",
	),
	"192.168.1.254",
);
assert.equal(parseWindowsDefaultGateway(""), null);
assert.equal(
	await getGatewayIp("darwin", async () => "gateway: 192.168.1.1\n"),
	"192.168.1.1",
);
assert.equal(
	await getGatewayIp("linux", async () => {
		throw new Error("ip: command not found");
	}),
	null,
);

// formatNetworkChain — local → gateway → pública, con ? si falta algún tramo
assert.equal(
	formatNetworkChain({
		localIp: "192.168.1.42",
		gatewayIp: "192.168.1.1",
		externalIp: { ip: "198.51.100.9", countryCode: "CL" },
	}),
	"192.168.1.42 → 192.168.1.1 → 🇨🇱 198.51.100.9",
);
assert.equal(
	formatNetworkChain({
		localIp: "192.168.1.42",
		gatewayIp: "192.168.1.1",
		externalIp: { ip: "198.51.100.9", countryCode: null },
	}),
	"192.168.1.42 → 192.168.1.1 → 🌐 198.51.100.9",
);
assert.equal(
	formatNetworkChain({
		localIp: "192.168.1.42",
		gatewayIp: null,
		externalIp: null,
	}),
	"192.168.1.42 → ? → ?",
);

console.log("network-ip: all checks passed");
