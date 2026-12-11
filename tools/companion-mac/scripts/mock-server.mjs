import { createServer } from "node:http";

const expectedKey = "sentinel-pulse-secret-9f8e7d6c";
const records = [];
const timers = new Set();

function readBody(req) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		req.on("data", (chunk) => chunks.push(chunk));
		req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
		req.on("error", reject);
	});
}

function sendJson(res, status, payload, extraHeaders = {}) {
	const body = JSON.stringify(payload);
	res.writeHead(status, { "content-type": "application/json", ...extraHeaders });
	res.end(body);
}

const server = createServer(async (req, res) => {
	const url = new URL(req.url ?? "/", "http://127.0.0.1");
	const method = (req.method ?? "GET").toUpperCase();

	if (method === "GET" && url.pathname === "/__records") {
		sendJson(res, 200, records);
		return;
	}
	if (method === "POST" && url.pathname === "/__reset") {
		records.length = 0;
		sendJson(res, 200, { ok: 1 });
		return;
	}

	const rawBody = await readBody(req);
	let parsed = null;
	try {
		parsed = JSON.parse(rawBody);
	} catch {
		parsed = null;
	}
	const isObject = Boolean(parsed) && typeof parsed === "object" && !Array.isArray(parsed);
	const headers = {};
	for (const [k, v] of Object.entries(req.headers)) {
		headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : String(v ?? "");
	}
	records.push({
		method,
		path: url.pathname,
		headers,
		rawBody,
		hasTypingKey: isObject ? Object.prototype.hasOwnProperty.call(parsed, "typing") : false,
		topLevelKeys: isObject ? Object.keys(parsed).sort() : [],
	});

	switch (url.pathname) {
		case "/ok":
			if (!isObject || parsed.key !== expectedKey) {
				sendJson(res, 401, { message: "Unauthorized" });
				return;
			}
			sendJson(res, 200, { ok: 1, typingInfo: parsed.typing });
			return;
		case "/html-200":
			res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
			res.end("<html><body>proxy page</body></html>");
			return;
		case "/bool-ok":
			sendJson(res, 200, { ok: true });
			return;
		case "/zero-ok":
			sendJson(res, 200, { ok: 0 });
			return;
		case "/redirect": {
			const address = server.address();
			const port = typeof address === "object" && address ? address.port : 0;
			res.writeHead(307, { location: `http://127.0.0.1:${port}/redirect-target` });
			res.end();
			return;
		}
		case "/redirect-target":
			sendJson(res, 200, { ok: 1 });
			return;
		case "/status-404":
			sendJson(res, 404, { message: "Not Found" });
			return;
		case "/status-429":
			sendJson(res, 429, { message: "Too Many Requests" });
			return;
		case "/status-502":
			sendJson(res, 502, { message: "Bad Gateway" });
			return;
		case "/slow": {
			const timer = setTimeout(() => {
				timers.delete(timer);
				if (!res.writableEnded) {
					sendJson(res, 200, { ok: 1 });
				}
			}, 1500);
			timers.add(timer);
			return;
		}
		default:
			sendJson(res, 404, { message: "Unknown route" });
	}
});

function shutdown() {
	for (const timer of timers) clearTimeout(timer);
	timers.clear();
	server.closeAllConnections?.();
	server.close(() => process.exit(0));
	setTimeout(() => process.exit(0), 200).unref();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

server.listen(0, "127.0.0.1", () => {
	const address = server.address();
	const port = typeof address === "object" && address ? address.port : 0;
	process.stdout.write(`${JSON.stringify({ port })}\n`);
});
