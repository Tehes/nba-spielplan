import { Impit } from "npm:impit@0.14.8";

const lockerHosts = new Set(["lockervision.nba.com", "lockervision.wnba.com"]);
const hosts = new Set(["cdn.nba.com", "cdn.wnba.com", "stats.nba.com", ...lockerHosts]);
// Public LockerVision website identifier, combined with the UTC date on each request.
const LOCKER_VISION_REF = "71a3fa62-64c0-4edf-ad80-60e0772a7474";
const client = new Impit({ browser: "chrome151", timeout: 16000 });
const pending = new Map();

function getUpstreamHeaders(url) {
	const isStats = url.hostname === "stats.nba.com";
	const wnba = url.hostname === "cdn.wnba.com" || (isStats && url.searchParams.get("LeagueID") === "10");
	const locker = lockerHosts.has(url.host);
	const origin = locker ? url.origin : wnba ? "https://www.wnba.com" : "https://www.nba.com";
	const headers = {
		"Accept": "application/json, text/plain, */*",
		"Accept-Encoding": "gzip, deflate, br",
		"Accept-Language": "en-US,en;q=0.9",
		"Origin": origin,
		"Referer": `${origin}/`,
		"Sec-Fetch-Dest": "empty",
		"Sec-Fetch-Mode": "cors",
		"Sec-Fetch-Site": isStats ? "cross-site" : "same-site",
	};
	if (isStats) {
		headers["x-nba-stats-origin"] = "stats";
		headers["x-nba-stats-token"] = "true";
	} else if (locker) {
		const date = new Date().toISOString().slice(0, 10).split("-").reverse().join("/");
		headers["Sec-Fetch-Site"] = "same-origin";
		headers["X-Requested-With"] = "XMLHttpRequest";
		headers.refHeader = btoa(`${LOCKER_VISION_REF}_${date}`);
	}
	return headers;
}

async function loadFeed(url) {
	const response = await client.fetch(url.href, { headers: getUpstreamHeaders(url) });
	const profile = ["/stats/commonteamroster", "/stats/teamplayerdashboard"].includes(url.pathname);
	if (url.host === "stats.nba.com" && profile) {
		// The replay API forwards Stats errors with their original status, content type and body.
		const headers = { "Content-Type": response.headers.get("content-type") || "application/json; charset=utf-8" };
		const body = [204, 205, 304].includes(response.status) ? null : await response.arrayBuffer();
		return { status: response.status, headers, body };
	}
	if (lockerHosts.has(url.host) && response.status === 204) {
		return { status: 204, body: null };
	}
	if (!response.ok) {
		await response.body?.cancel();
		return { status: response.status, body: null };
	}
	// Some schedules are served as text/plain. Never forward an HTML error page as game data.
	const body = await response.arrayBuffer();
	JSON.parse(new TextDecoder().decode(body));
	const responseHeaders = { "Content-Type": "application/json; charset=utf-8" };
	for (const name of ["cache-control", "last-modified", "etag"]) {
		if (response.headers.has(name)) {
			responseHeaders[name] = response.headers.get(name);
		}
	}
	return { status: response.status, headers: responseHeaders, body };
}

export async function handleRequest(request) {
	const path = new URL(request.url).pathname;
	if (path === "/ready") {
		return new Response(null, { status: 204 });
	}
	const target = request.headers.get("X-Feed-Url");
	if (path !== "/feed" || !URL.canParse(target)) {
		return new Response(null, { status: 400 });
	}
	const url = new URL(target);
	if (url.protocol !== "https:" || !hosts.has(url.host) || url.username || url.password) {
		return new Response(null, { status: 403 });
	}

	// Share only concurrent reads. Each caller gets its own consumable response.
	if (!pending.has(url.href)) {
		pending.set(url.href, loadFeed(url).finally(() => pending.delete(url.href)));
	}
	try {
		const { status, headers, body } = await pending.get(url.href);
		return new Response(body, { status, headers });
	} catch (error) {
		console.error("Feed request failed", url.href, error);
		return new Response(null, { status: 502, headers: { "X-Feed-Error": "1" } });
	}
}

if (import.meta.main) {
	Deno.serve({ port: 8080 }, handleRequest);
}
