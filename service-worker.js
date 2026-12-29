// Keep PROJECT_SLUG in sync with js/service-worker-manager.js so both use the same cache prefix.
function getProjectSlugFromSW() {
	const scopeUrl = new URL(self.registration.scope);
	const hostname = scopeUrl.hostname;
	const pathParts = scopeUrl.pathname.split("/").filter(Boolean);

	const isGitHubPages = hostname.endsWith(".github.io");

	if (isGitHubPages && pathParts.length > 0) {
		return pathParts[0].toLowerCase();
	}

	return hostname.replace(/[^\w-]/g, "_").toLowerCase();
}

const PROJECT_SLUG = getProjectSlugFromSW();
const VERSION = "2026-12-29-v14";
const CACHE_PREFIX = `${PROJECT_SLUG}-cache-`;
const CACHE_NAME = `${CACHE_PREFIX}${VERSION}`;

// Define allowed origins for caching
const ALLOWED_ORIGINS = new Set([
	self.location.origin,
	"https://fonts.googleapis.com",
	"https://fonts.gstatic.com",
	// add more if needed
]);

async function cacheTeamLogos() {
	const teamsUrl = new URL("data/teams.json", self.registration.scope);
	const response = await fetch(teamsUrl, { cache: "reload" });
	if (!response.ok) {
		throw new Error(`Team data returned status ${response.status}.`);
	}
	const leagues = await response.clone().json();
	const cache = await caches.open(CACHE_NAME);
	await cache.put(teamsUrl, response);

	const paths = ["img/no-logo.svg"];
	for (const [league, teams] of Object.entries(leagues)) {
		const directory = `img/${league.toUpperCase()}`;
		for (const [code, team] of Object.entries(teams)) {
			paths.push(`${directory}/${code}.svg`);
			for (const variant of Object.values(team.logos ?? {})) {
				paths.push(`${directory}/${variant.file}`);
			}
		}
	}

	// A missing logo should not prevent the other logos or the worker from being installed.
	await Promise.all(paths.map((path) => {
		const request = new Request(new URL(path, self.registration.scope), { cache: "reload" });
		return cache.add(request).catch((error) => console.warn("Could not cache team logo:", path, error));
	}));
}

self.addEventListener("install", (event) => {
	event.waitUntil(
		cacheTeamLogos()
			.catch((error) => console.warn("Could not precache team logos:", error))
			.then(() => self.skipWaiting()),
	);
});

self.addEventListener("message", (event) => {
	if (event?.data?.type === "SKIP_WAITING") {
		self.skipWaiting();
	}
});

// Example: cache-first / stale-while-revalidate for GET requests
self.addEventListener("fetch", (event) => {
	if (event.request.method !== "GET") {
		return;
	}

	const requestUrl = new URL(event.request.url);

	if (!ALLOWED_ORIGINS.has(requestUrl.origin)) {
		return;
	}

	// Static pages in this scope read query parameters only on the client.
	const inScope = requestUrl.href.startsWith(self.registration.scope);
	const isStaticHtmlNavigation = event.request.mode === "navigate" && inScope &&
		(requestUrl.pathname.endsWith("/") || /\.html?$/i.test(requestUrl.pathname));
	const cacheKey = isStaticHtmlNavigation ? requestUrl.origin + requestUrl.pathname : event.request;

	event.respondWith(
		caches.open(CACHE_NAME).then(async (cache) => {
			const cached = await cache.match(cacheKey);

			// A new SW cache can still receive old app files from the browser's HTTP cache.
			const revalidate = !cached && inScope && event.request.destination !== "" &&
				event.request.cache === "default";
			const fetchPromise = fetch(event.request, revalidate ? { cache: "no-cache" } : undefined);

			event.waitUntil(
				fetchPromise.then((response) => {
					if (response.ok || response.type === "opaque") {
						return cache.put(cacheKey, response.clone());
					}
				}).catch((error) => {
					console.warn("Service Worker cache refresh failed:", error);
				}),
			);

			return cached || fetchPromise;
		}),
	);
});

// Clean up old caches for this project only
self.addEventListener("activate", (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((names) =>
				Promise.all(
					names
						.filter((name) => {
							// only caches of this project
							if (!name.startsWith(CACHE_PREFIX)) {
								return false;
							}
							// keep current cache
							if (name === CACHE_NAME) {
								return false;
							}
							// never touch data caches like "<slug>-data-cache"
							if (name.includes("-data-cache")) {
								return false;
							}
							return true;
						})
						.map((name) => caches.delete(name)),
				)
			),
	);
	event.waitUntil(self.clients.claim());
});
