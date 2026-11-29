//! Loopback redirect for OAuth 2.1 + PKCE (RFC 8252 §7.3). `oauth_listen` binds 127.0.0.1 on a
//! random port; `oauth_wait` accepts connections until one hits `/callback`, answers the browser with
//! a static page, and returns `code` + `state`. The page echoes nothing from the request.

use serde::Serialize;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const WAIT: Duration = Duration::from_secs(300);

#[derive(Default)]
pub struct Pending(Mutex<HashMap<u16, TcpListener>>);

#[derive(Serialize)]
pub struct Callback {
    code: String,
    state: String,
}

#[tauri::command]
pub fn oauth_listen(pending: tauri::State<'_, Pending>) -> Result<u16, String> {
    let l = TcpListener::bind("127.0.0.1:0").map_err(|e| format!("cannot open loopback listener: {e}"))?;
    let port = l.local_addr().map_err(|e| e.to_string())?.port();
    pending.0.lock().map_err(|_| "lock poisoned")?.insert(port, l);
    Ok(port)
}

const PAGE_OK: &str = "<!doctype html><meta charset=utf-8><title>Carpathum Grid</title><body style=\"font-family:sans-serif;padding:40px\"><h1>Signed in</h1><p>You can close this window and return to Carpathum Grid.</p>";
const PAGE_ERR: &str = "<!doctype html><meta charset=utf-8><title>Carpathum Grid</title><body style=\"font-family:sans-serif;padding:40px\"><h1>Sign-in was not completed</h1><p>Return to Carpathum Grid and try again.</p>";

fn respond(stream: &mut std::net::TcpStream, status: &str, body: &str) {
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
}

#[tauri::command]
pub async fn oauth_wait(pending: tauri::State<'_, Pending>, port: u16) -> Result<Callback, String> {
    let listener = pending
        .0
        .lock()
        .map_err(|_| "lock poisoned")?
        .remove(&port)
        .ok_or("no listener for this port")?;
    tauri::async_runtime::spawn_blocking(move || wait_on(listener, WAIT))
    .await
    .map_err(|e| e.to_string())?
}

/// Accept connections until one hits `/callback` (or the timeout passes).
pub fn wait_on(listener: TcpListener, wait: Duration) -> Result<Callback, String> {
        listener.set_nonblocking(true).map_err(|e| e.to_string())?;
        let deadline = Instant::now() + wait;
        loop {
            if Instant::now() > deadline {
                return Err("sign-in timed out".to_string());
            }
            match listener.accept() {
                Ok((mut stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                    let mut line = String::new();
                    if BufReader::new(&stream).read_line(&mut line).is_err() {
                        continue;
                    }
                    // "GET /callback?code=…&state=… HTTP/1.1"
                    let target = line.split_whitespace().nth(1).unwrap_or("");
                    let Ok(url) = url::Url::parse(&format!("http://127.0.0.1{target}")) else {
                        respond(&mut stream, "400 Bad Request", PAGE_ERR);
                        continue;
                    };
                    if url.path() != "/callback" {
                        respond(&mut stream, "404 Not Found", PAGE_ERR); // e.g. /favicon.ico
                        continue;
                    }
                    let q: HashMap<String, String> = url.query_pairs().into_owned().collect();
                    if let Some(err) = q.get("error") {
                        respond(&mut stream, "200 OK", PAGE_ERR);
                        return Err(format!("sign-in refused: {err}"));
                    }
                    match (q.get("code"), q.get("state")) {
                        (Some(code), Some(state)) => {
                            respond(&mut stream, "200 OK", PAGE_OK);
                            return Ok(Callback { code: code.clone(), state: state.clone() });
                        }
                        _ => respond(&mut stream, "400 Bad Request", PAGE_ERR),
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(100)),
                Err(e) => return Err(e.to_string()),
            }
        }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::net::TcpStream;

    fn hit(port: u16, path: &str) -> String {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(s, "GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).unwrap();
        out
    }

    fn run(paths: &'static [&'static str]) -> (Result<Callback, String>, Vec<String>) {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let client = std::thread::spawn(move || paths.iter().map(|p| hit(port, p)).collect::<Vec<_>>());
        let r = wait_on(l, Duration::from_secs(5));
        (r, client.join().unwrap())
    }

    #[test]
    fn ignores_other_paths_then_returns_code_and_state() {
        let (r, pages) = run(&["/favicon.ico", "/callback?code=abc&state=xyz"]);
        let cb = r.unwrap();
        assert_eq!((cb.code.as_str(), cb.state.as_str()), ("abc", "xyz"));
        assert!(pages[0].starts_with("HTTP/1.1 404"));
        assert!(pages[1].contains("Signed in"));
    }

    #[test]
    fn error_redirect_is_reported_and_page_echoes_nothing() {
        let (r, pages) = run(&["/callback?error=access_denied&error_description=%3Cscript%3E"]);
        assert_eq!(r.err().unwrap(), "sign-in refused: access_denied");
        assert!(!pages[0].contains("<script>"));
    }

    #[test]
    fn missing_state_keeps_waiting_until_a_complete_callback() {
        let (r, pages) = run(&["/callback?code=abc", "/callback?code=def&state=s"]);
        assert_eq!(r.unwrap().code, "def");
        assert!(pages[0].starts_with("HTTP/1.1 400"));
    }

    #[test]
    fn times_out() {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        assert_eq!(wait_on(l, Duration::from_millis(300)).err().unwrap(), "sign-in timed out");
    }
}
