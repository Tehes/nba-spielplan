// Deno-only bindings for the Worker and the private feed service.
export const env = {};
export default JSON.stringify({ nba: { BOS: { id: 1610612738 }, MIA: { id: 1610612748 } } });

export class DurableObject {
	constructor(ctx) {
		this.ctx = ctx;
	}
}

export class Impit {
	fetch(url, options) {
		return env.upstream(new URL(url), options.headers);
	}
}

// Use the system SQLite CLI for the actual schema, queries and persistent BLOBs.
export function testStorage(file) {
	const entries = new Map();
	const kv = {
		get: (key) => structuredClone(entries.get(key)),
		put: (key, value) => entries.set(key, structuredClone(value)),
	};
	const sql = {
		exec(statement, ...values) {
			const query = statement.replaceAll("?", () => {
				const value = values.shift();
				if (value === null) {
					return "NULL";
				}
				if (value instanceof ArrayBuffer) {
					return `X'${new Uint8Array(value).toHex()}'`;
				}
				if (typeof value === "number") {
					return String(value);
				}
				return `'${value.replaceAll("'", "''")}'`;
			});
			// SQLite's JSON output cannot represent binary values.
			const output = query.replace(/^SELECT body,/, "SELECT typeof(body) AS encoding, hex(body) AS body,");
			const result = new Deno.Command("sqlite3", { args: ["-json", file, output] }).outputSync();
			const decoder = new TextDecoder();
			if (!result.success) {
				throw new Error(decoder.decode(result.stderr));
			}
			const rows = JSON.parse(decoder.decode(result.stdout) || "[]");
			for (const row of rows) {
				if (row.encoding) {
					const bytes = Uint8Array.fromHex(row.body);
					row.body = row.encoding === "null" ? null : row.encoding === "blob" ? bytes.buffer : decoder.decode(bytes);
					delete row.encoding;
				}
			}
			rows.toArray = () => [...rows];
			return rows;
		},
	};
	return { kv, sql };
}
