import { Impit } from "npm:impit@0.14.8";

const hosts = new Set(["cdn.nba.com", "cdn.wnba.com", "stats.nba.com"]);
const client = new Impit({ browser: "chrome151", timeout: 16000 });
const pending = new Map();

async function loadFeed(url) {
	const isStats = url.hostname === "stats.nba.com";
	const wnba = url.hostname === "cdn.wnba.com" || (isStats && url.searchParams.get("LeagueID") === "10");
	const origin = wnba ? "https://www.wnba.com" : "https://www.nba.com";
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
	}

	const response = await client.fetch(url.href, { headers });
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

async function handleRequest(request) {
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
		return new Response(null, { status: 502 });
	}
}

Deno.serve({ port: 8080 }, handleRequest);
