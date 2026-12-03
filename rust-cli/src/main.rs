//! recordly-cli: Rust CLI & AI Agent controller for Recordly.
//!
//! Talks to Recordly's local Electron Agent Control Server (127.0.0.1:47821).
//! Works alongside manual GUI usage: an AI agent or human can inspect sources,
//! start/stop recording, or run an automated demo command while Recordly captures.

use serde::{Deserialize, Serialize};
use std::env;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::process::{self, Command};
use std::thread;
use std::time::Duration;

const DEFAULT_PORT: u16 = 47821;

#[derive(Debug, Deserialize, Serialize)]
struct StatusResponse {
    ok: bool,
    recording: bool,
    #[serde(rename = "selectedSourceId")]
    selected_source_id: Option<String>,
    #[serde(rename = "selectedSourceName")]
    selected_source_name: Option<String>,
    #[serde(rename = "recordingsDir")]
    recordings_dir: Option<String>,
    #[serde(rename = "hudReady", default)]
    hud_ready: bool,
}

fn agent_port() -> u16 {
    env::var("RECORDLY_AGENT_PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(DEFAULT_PORT)
}

fn http_request(host: &str, port: u16, method: &str, path: &str, body: Option<&str>) -> Result<(u16, String), String> {
    let mut stream = TcpStream::connect((host, port))
        .map_err(|e| format!("cannot connect to Recordly at {host}:{port} ({e}). Is Recordly running?"))?;
    stream.set_read_timeout(Some(Duration::from_secs(10))).ok();
    let payload = body.unwrap_or("");
    let req = format!(
        "{method} {path} HTTP/1.1\r\nHost: {host}:{port}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{payload}",
        payload.len()
    );
    stream.write_all(req.as_bytes()).map_err(|e| format!("write error: {e}"))?;
    let mut raw = String::new();
    stream.read_to_string(&mut raw).map_err(|e| format!("read error: {e}"))?;
    parse_http_response(&raw)
}

fn parse_http_response(raw: &str) -> Result<(u16, String), String> {
    let (head, body) = raw
        .split_once("\r\n\r\n")
        .ok_or_else(|| "malformed HTTP response".to_string())?;
    let status_line = head.lines().next().unwrap_or("");
    let code = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or_else(|| format!("invalid HTTP status line: {status_line}"))?;
    Ok((code, body.trim().to_string()))
}

fn flag_val(args: &[String], name: &str) -> Option<String> {
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1))
        .cloned()
}

fn has_flag(args: &[String], name: &str) -> bool {
    args.iter().any(|a| a == name)
}

fn ensure_running(port: u16, launch: bool) -> Result<(), String> {
    if http_request("127.0.0.1", port, "GET", "/api/status", None).is_ok() {
        return Ok(());
    }
    if !launch {
        return Err(format!(
            "Recordly is not listening on 127.0.0.1:{port}. Start Recordly or pass --launch."
        ));
    }
    let exe = env::var("RECORDLY_EXE").unwrap_or_else(|_| "Recordly.exe".to_string());
    Command::new(&exe)
        .spawn()
        .map_err(|e| format!("failed to launch {exe}: {e}"))?;
    for _ in 0..30 {
        thread::sleep(Duration::from_millis(500));
        if http_request("127.0.0.1", port, "GET", "/api/status", None).is_ok() {
            return Ok(());
        }
    }
    Err("timed out waiting for Recordly agent server".to_string())
}

fn run_demo(port: u16, duration: u64, cmd: Option<String>, launch: bool) -> Result<(), String> {
    ensure_running(port, launch)?;
    let (code, body) = http_request("127.0.0.1", port, "POST", "/api/start", Some("{}"))?;
    if code >= 400 {
        return Err(format!("start failed ({code}): {body}"));
    }
    println!("recordly-cli: recording started ({body})");

    if let Some(c) = cmd {
        let status = if cfg!(windows) {
            Command::new("powershell").args(["-NoProfile", "-Command", &c]).status()
        } else {
            Command::new("sh").args(["-c", &c]).status()
        }
        .map_err(|e| format!("demo command failed: {e}"))?;
        println!("recordly-cli: demo command exited with {status}");
    } else {
        thread::sleep(Duration::from_secs(duration));
    }

    let (stop_code, stop_body) = http_request("127.0.0.1", port, "POST", "/api/stop", Some("{}"))?;
    if stop_code >= 400 {
        return Err(format!("stop failed ({stop_code}): {stop_body}"));
    }
    println!("recordly-cli: recording stopped ({stop_body})");
    Ok(())
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let port = agent_port();
    let cmd = args.get(1).map(String::as_str).unwrap_or("help");

    let res: Result<(), String> = match cmd {
        "status" => http_request("127.0.0.1", port, "GET", "/api/status", None).and_then(|(_, b)| {
            let st: StatusResponse = serde_json::from_str(&b).map_err(|e| format!("bad status json: {e}"))?;
            println!("{}", serde_json::to_string_pretty(&st).unwrap_or(b));
            Ok(())
        }),
        "sources" => http_request("127.0.0.1", port, "GET", "/api/sources", None).map(|(_, b)| println!("{b}")),
        "recordings" => http_request("127.0.0.1", port, "GET", "/api/recordings", None).map(|(_, b)| println!("{b}")),
        "start" => {
            let launch = has_flag(&args, "--launch");
            ensure_running(port, launch).and_then(|_| {
                let (c, b) = http_request("127.0.0.1", port, "POST", "/api/start", Some("{}"))?;
                if c >= 400 { return Err(format!("start failed ({c}): {b}")); }
                println!("{b}");
                if let Some(d) = flag_val(&args, "--duration").and_then(|s| s.parse::<u64>().ok()) {
                    thread::sleep(Duration::from_secs(d));
                    let (_, sb) = http_request("127.0.0.1", port, "POST", "/api/stop", Some("{}"))?;
                    println!("{sb}");
                }
                Ok(())
            })
        }
        "stop" => http_request("127.0.0.1", port, "POST", "/api/stop", Some("{}")).map(|(_, b)| println!("{b}")),
        "zoom" => {
            let start_ms: u64 = flag_val(&args, "--start-ms").and_then(|s| s.parse().ok()).unwrap_or(0);
            let end_ms: u64 = flag_val(&args, "--end-ms").and_then(|s| s.parse().ok()).unwrap_or(start_ms + 3000);
            let depth: u8 = flag_val(&args, "--depth").and_then(|s| s.parse().ok()).unwrap_or(2);
            let cx: f64 = flag_val(&args, "--cx").and_then(|s| s.parse().ok()).unwrap_or(0.5);
            let cy: f64 = flag_val(&args, "--cy").and_then(|s| s.parse().ok()).unwrap_or(0.5);
            let mode = flag_val(&args, "--mode").unwrap_or_else(|| "auto".to_string());
            let payload = serde_json::json!({
                "startMs": start_ms, "endMs": end_ms, "depth": depth, "cx": cx, "cy": cy, "mode": mode
            })
            .to_string();
            http_request("127.0.0.1", port, "POST", "/api/zoom", Some(&payload)).map(|(_, b)| println!("{b}"))
        }
        "focus" => {
            let cx: f64 = flag_val(&args, "--cx").and_then(|s| s.parse().ok()).unwrap_or(0.5);
            let cy: f64 = flag_val(&args, "--cy").and_then(|s| s.parse().ok()).unwrap_or(0.5);
            let mut obj = serde_json::Map::new();
            obj.insert("cx".into(), serde_json::json!(cx));
            obj.insert("cy".into(), serde_json::json!(cy));
            if let Some(id) = flag_val(&args, "--id") {
                obj.insert("id".into(), serde_json::json!(id));
            }
            if let Some(d) = flag_val(&args, "--depth").and_then(|s| s.parse::<u8>().ok()) {
                obj.insert("depth".into(), serde_json::json!(d));
            }
            let payload = serde_json::Value::Object(obj).to_string();
            http_request("127.0.0.1", port, "POST", "/api/focus", Some(&payload)).map(|(_, b)| println!("{b}"))
        }
        "storyboard" => {
            let sb_res = args
                .get(2)
                .cloned()
                .or_else(|| flag_val(&args, "--file"))
                .ok_or_else(|| "usage: recordly-cli storyboard <file.json> [--out demo.mp4]".to_string());
            sb_res.and_then(|sb| {
                let mut obj = serde_json::Map::new();
                obj.insert("storyboardPath".into(), serde_json::json!(sb));
                if let Some(out) = flag_val(&args, "--out") {
                    obj.insert("outPath".into(), serde_json::json!(out));
                }
                let payload = serde_json::Value::Object(obj).to_string();
                http_request("127.0.0.1", port, "POST", "/api/storyboard", Some(&payload)).map(|(_, b)| println!("{b}"))
            })
        }
        "demo" => {
            let dur = flag_val(&args, "--duration").and_then(|s| s.parse::<u64>().ok()).unwrap_or(10);
            let shell_cmd = flag_val(&args, "--cmd");
            let launch = has_flag(&args, "--launch");
            run_demo(port, dur, shell_cmd, launch)
        }
        _ => {
            println!("recordly-cli (Rust) — AI Agent & CLI controller for Recordly\n\
                      Commands:\n  \
                        status | sources | recordings\n  \
                        start [--duration SEC] [--launch]\n  \
                        stop\n  \
                        zoom --start-ms MS --end-ms MS [--depth 1..6] [--cx 0.5] [--cy 0.5]\n  \
                        focus --cx X --cy Y [--id ID] [--depth 1..6]\n  \
                        storyboard <file.json> [--out demo.mp4]\n  \
                        demo [--duration SEC] [--cmd CMD] [--launch]");
            Ok(())
        }
    };

    if let Err(e) = res {
        eprintln!("recordly-cli error: {e}");
        process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_http_json_response() {
        let raw = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{\"ok\":true,\"recording\":false}";
        let (code, body) = parse_http_response(raw).unwrap();
        assert_eq!(code, 200);
        let st: StatusResponse = serde_json::from_str(&body).unwrap();
        assert!(st.ok && !st.recording);
    }

    #[test]
    fn parses_flags_correctly() {
        let args = vec![
            "recordly-cli".into(),
            "demo".into(),
            "--duration".into(),
            "15".into(),
            "--launch".into(),
        ];
        assert_eq!(flag_val(&args, "--duration").as_deref(), Some("15"));
        assert!(has_flag(&args, "--launch"));
        assert!(!has_flag(&args, "--missing"));
    }
}
