import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { BrowserWindow, desktopCapturer } from "electron";
import { RECORDINGS_DIR } from "./appPaths";
import { getSelectedSourceId } from "./ipc/handlers";

export interface AgentZoomPayload {
	startMs: number;
	endMs: number;
	depth?: 1 | 2 | 3 | 4 | 5 | 6;
	cx?: number;
	cy?: number;
	mode?: "auto" | "manual";
}

export interface AgentFocusPayload {
	id?: string;
	cx: number;
	cy: number;
	depth?: 1 | 2 | 3 | 4 | 5 | 6;
}

export interface AgentControlDeps {
	isRecording: () => boolean;
	getSelectedSourceName: () => string;
	requestStart: () => boolean;
	requestStop: () => void;
	addZoomRegion?: (payload: AgentZoomPayload) => boolean;
	updateZoomFocus?: (payload: AgentFocusPayload) => boolean;
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
	const chunks: Buffer[] = [];
	for await (const chunk of req) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
	}
	const raw = Buffer.concat(chunks).toString("utf-8").trim();
	if (!raw) return {};
	return JSON.parse(raw) as Record<string, unknown>;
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

			if (method === "POST" && url === "/api/zoom") {
				const body = await readJsonBody(req);
				const startMs = Number(body.startMs);
				const endMs = Number(body.endMs);
				if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
					return sendJson(400, { ok: false, error: "invalid_span" });
				}
				const depthRaw = body.depth !== undefined ? Number(body.depth) : undefined;
				const depth =
					depthRaw !== undefined && depthRaw >= 1 && depthRaw <= 6
						? (Math.round(depthRaw) as 1 | 2 | 3 | 4 | 5 | 6)
						: undefined;
				const payload: AgentZoomPayload = {
					startMs: Math.round(startMs),
					endMs: Math.round(endMs),
					depth,
					cx: body.cx !== undefined ? Number(body.cx) : undefined,
					cy: body.cy !== undefined ? Number(body.cy) : undefined,
					mode: body.mode === "manual" ? "manual" : "auto",
				};
				const sent = deps.addZoomRegion ? deps.addZoomRegion(payload) : false;
				return sendJson(sent ? 200 : 409, { ok: sent, zoom: payload });
			}

			if (method === "POST" && url === "/api/focus") {
				const body = await readJsonBody(req);
				const cx = Number(body.cx);
				const cy = Number(body.cy);
				if (!Number.isFinite(cx) || !Number.isFinite(cy)) {
					return sendJson(400, { ok: false, error: "invalid_focus" });
				}
				const depthRaw = body.depth !== undefined ? Number(body.depth) : undefined;
				const depth =
					depthRaw !== undefined && depthRaw >= 1 && depthRaw <= 6
						? (Math.round(depthRaw) as 1 | 2 | 3 | 4 | 5 | 6)
						: undefined;
				const payload: AgentFocusPayload = {
					id: typeof body.id === "string" ? body.id : undefined,
					cx,
					cy,
					depth,
				};
				const sent = deps.updateZoomFocus ? deps.updateZoomFocus(payload) : false;
				return sendJson(sent ? 200 : 409, { ok: sent, focus: payload });
			}

			if (method === "POST" && url === "/api/storyboard") {
				const body = await readJsonBody(req);
				const storyboardPath =
					typeof body.storyboardPath === "string" ? body.storyboardPath.trim() : "";
				if (!storyboardPath) {
					return sendJson(400, { ok: false, error: "missing_storyboard_path" });
				}
				const outPath =
					typeof body.outPath === "string" && body.outPath.trim()
						? body.outPath.trim()
						: path.join(RECORDINGS_DIR, `storyboard-${Date.now()}.mp4`);
				const pythonBin = process.env.RECORDLY_PYTHON || "python";
				const agentRepo = process.env.RECORDLY_AGENT_DIR || "D:\\recordly-agent";
				const child = spawn(
					pythonBin,
					["-m", "recordly_agent", "build", storyboardPath, "-o", outPath],
					{
						env: {
							...process.env,
							PYTHONPATH: process.env.PYTHONPATH
								? `${agentRepo}${path.delimiter}${process.env.PYTHONPATH}`
								: agentRepo,
						},
						detached: true,
						stdio: "ignore",
						windowsHide: true,
					},
				);
				child.unref();
				return sendJson(202, { ok: true, pid: child.pid ?? null, outPath });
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
