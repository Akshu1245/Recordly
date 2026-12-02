import fs from "node:fs/promises";
import http from "node:http";
import { BrowserWindow, desktopCapturer } from "electron";
import { RECORDINGS_DIR } from "./appPaths";
import { getSelectedSourceId } from "./ipc/handlers";

export interface AgentControlDeps {
	isRecording: () => boolean;
	getSelectedSourceName: () => string;
	requestStart: () => boolean;
	requestStop: () => void;
}

const DEFAULT_PORT = 47821;

export function startAgentControlServer(deps: AgentControlDeps): http.Server {
	const port = Number(process.env.RECORDLY_AGENT_PORT || DEFAULT_PORT);
	const server = http.createServer(async (req, res) => {
		const url = req.url || "/";
		const method = req.method || "GET";
		const sendJson = (code: number, data: unknown) => {
			const payload = JSON.stringify(data);
			res.writeHead(code, {
				"Content-Type": "application/json; charset=utf-8",
				"Content-Length": String(Buffer.byteLength(payload)),
			});
			res.end(payload);
		};

		try {
			if (method === "GET" && url === "/api/status") {
				const hudReady = BrowserWindow.getAllWindows().some(
					(w) => !w.isDestroyed() && !w.webContents.isDestroyed(),
				);
				return sendJson(200, {
					ok: true,
					recording: deps.isRecording(),
					selectedSourceId: getSelectedSourceId(),
					selectedSourceName: deps.getSelectedSourceName(),
					recordingsDir: RECORDINGS_DIR,
					hudReady,
				});
			}

			if (method === "GET" && url === "/api/sources") {
				const sources = await desktopCapturer.getSources({
					types: ["screen", "window"],
					thumbnailSize: { width: 0, height: 0 },
				});
				return sendJson(200, {
					ok: true,
					sources: sources.map((s) => ({ id: s.id, name: s.name })),
				});
			}

			if (method === "POST" && url === "/api/start") {
				const started = deps.requestStart();
				return sendJson(started ? 200 : 409, { ok: started, recording: deps.isRecording() });
			}

			if (method === "POST" && url === "/api/stop") {
				deps.requestStop();
				return sendJson(200, { ok: true, stopping: true });
			}

			if (method === "GET" && url === "/api/recordings") {
				let files: string[] = [];
				try {
					files = await fs.readdir(RECORDINGS_DIR);
				} catch {
					files = [];
				}
				return sendJson(200, { ok: true, dir: RECORDINGS_DIR, files: files.sort().slice(-30) });
			}

			return sendJson(404, { ok: false, error: "not_found" });
		} catch (err) {
			return sendJson(500, { ok: false, error: String(err) });
		}
	});

	server.on("error", (err) => {
		console.warn("[agentControl] server error:", err.message);
	});
	server.listen(port, "127.0.0.1", () => {
		console.log(`[agentControl] listening on http://127.0.0.1:${port}`);
	});
	return server;
}
