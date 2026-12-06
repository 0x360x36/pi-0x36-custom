import assert from "node:assert";
import {
	fetchExternalIp,
	flagEmoji,
	IP_PROVIDER,
	parseIp,
	parseIpInfo,
	type FetchLike,
} from "../extensions/lib/external-ip.ts";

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

console.log("external-ip: all checks passed");
