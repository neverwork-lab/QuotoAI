//! In-memory authorization sessions, PKCE helpers, and the local browser callback.

use std::collections::HashMap;
use std::sync::Arc;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::Mutex;

use crate::domain::OAuthPendingSession;
use crate::error::{AppError, Result};

/// Clones share session state between background workers and IPC commands.
#[derive(Clone, Default)]
pub struct OAuthSessionManager {
    sessions: Arc<Mutex<HashMap<String, OAuthPendingSession>>>,
}

impl OAuthSessionManager {
    pub async fn insert(&self, session: OAuthPendingSession) {
        let mut guard = self.sessions.lock().await;
        guard.insert(session.session_id.clone(), session);
    }

    pub async fn is_pending(&self, session_id: &str) -> bool {
        self.sessions
            .lock()
            .await
            .get(session_id)
            .is_some_and(|session| session.status == "pending")
    }

    pub async fn poll(&self, session_id: &str) -> Option<OAuthPendingSession> {
        self.sessions.lock().await.get(session_id).cloned()
    }

    /// Persists only pending sessions. Holding the session lock during the
    /// synchronous write prevents cancellation from racing with completion.
    pub async fn complete(
        &self,
        session_id: &str,
        persist: impl FnOnce() -> Result<crate::domain::AccountRecord>,
    ) -> Result<bool> {
        let mut sessions = self.sessions.lock().await;
        let Some(session) = sessions
            .get_mut(session_id)
            .filter(|session| session.status == "pending")
        else {
            return Ok(false);
        };
        session.account = Some(persist()?);
        session.status = "completed".into();
        Ok(true)
    }

    pub async fn update<F>(&self, session_id: &str, f: F)
    where
        F: FnOnce(&mut OAuthPendingSession),
    {
        let mut guard = self.sessions.lock().await;
        if let Some(s) = guard
            .get_mut(session_id)
            .filter(|session| session.status == "pending")
        {
            f(s);
        }
    }

    /// Lets the frontend poll terminal results for a limited time before eviction.
    pub async fn forget_after(&self, session_id: String) {
        tokio::time::sleep(std::time::Duration::from_secs(1200)).await;
        self.cancel(&session_id).await;
    }

    pub async fn cancel(&self, session_id: &str) {
        self.sessions.lock().await.remove(session_id);
    }
}

pub fn generate_pkce() -> Result<(String, String)> {
    let mut raw = [0u8; 32];
    getrandom::fill(&mut raw).map_err(|e| AppError::OAuth(format!("RNG failed: {e}")))?;
    let verifier = URL_SAFE_NO_PAD.encode(raw);
    let mut hasher = Sha256::new();
    hasher.update(verifier.as_bytes());
    let challenge = URL_SAFE_NO_PAD.encode(hasher.finalize());
    Ok((verifier, challenge))
}

pub fn generate_state() -> Result<String> {
    let mut raw = [0u8; 16];
    getrandom::fill(&mut raw).map_err(|e| AppError::OAuth(format!("RNG failed: {e}")))?;
    Ok(URL_SAFE_NO_PAD.encode(raw))
}

/// Codex OAuth loopback (release). High port to reduce collisions with system services.
pub const CODEX_OAUTH_PORT_RELEASE: u16 = 51455;
/// Codex OAuth loopback (dev / debug profile).
pub const CODEX_OAUTH_PORT_DEV: u16 = 51456;
/// Antigravity public Google desktop client requires this exact redirect port.
pub const ANTIGRAVITY_OAUTH_PORT: u16 = 51121;

/// Binds an IPv4 loopback listener. If the preferred port is busy, the OS chooses one.
pub async fn bind_loopback_listener(preferred_port: Option<u16>) -> Result<(TcpListener, u16)> {
    if let Some(port) = preferred_port {
        if let Ok(listener) = TcpListener::bind(("127.0.0.1", port)).await {
            return Ok((listener, port));
        }
    }
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let port = listener.local_addr()?.port();
    Ok((listener, port))
}

/// Waits for a callback with the expected state. Unrelated requests leave the
/// listener available for the browser's redirect until the deadline.
pub async fn wait_for_loopback_code(
    listener: TcpListener,
    expected_state: &str,
    product_name: &str,
    deep_link_scheme: &str,
    callback_path: &str,
) -> Result<String> {
    use std::time::Duration;
    use tokio::io::{AsyncBufReadExt, BufReader};
    use tokio::time::timeout;

    timeout(Duration::from_secs(300), async {
        loop {
            let (mut socket, _) = listener.accept().await?;
            // Bound each request line so an idle connection cannot monopolize the listener.
            let request = timeout(Duration::from_secs(3), async {
                let mut line = Vec::new();
                BufReader::new((&mut socket).take(8192))
                    .read_until(b'\n', &mut line)
                    .await?;
                Ok::<_, std::io::Error>(line)
            })
            .await;
            let Ok(Ok(line)) = request else { continue };
            let request = String::from_utf8_lossy(&line);
            let mut parts = request.split_whitespace();
            if parts.next() != Some("GET") {
                continue;
            }
            let Some(path) = parts.next() else { continue };
            let Ok(parsed) = url::Url::parse(&format!("http://localhost{path}")) else {
                continue;
            };
            if parsed.path() != callback_path {
                continue;
            }
            let params: HashMap<_, _> = parsed.query_pairs().collect();
            if params.get("state").map(|state| state.as_ref()) != Some(expected_state) {
                let _ = socket
                    .write_all(callback_response(false, product_name, deep_link_scheme).as_bytes())
                    .await;
                continue;
            }
            if params.contains_key("error") {
                let _ = socket
                    .write_all(callback_response(false, product_name, deep_link_scheme).as_bytes())
                    .await;
                return Err(AppError::OAuth("Provider rejected authorization".into()));
            }
            if let Some(code) = params.get("code").filter(|code| !code.is_empty()) {
                let _ = socket
                    .write_all(callback_response(true, product_name, deep_link_scheme).as_bytes())
                    .await;
                return Ok(code.to_string());
            }
            let _ = socket
                .write_all(callback_response(false, product_name, deep_link_scheme).as_bytes())
                .await;
        }
    })
    .await
    .map_err(|_| AppError::OAuth("OAuth callback timed out after 5 minutes".into()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cancelled_session_cannot_persist_an_account() {
        use crate::domain::ProviderKind;

        let sessions = OAuthSessionManager::default();
        let session_id = "cancel-test";
        sessions
            .insert(OAuthPendingSession {
                session_id: session_id.into(),
                provider: ProviderKind::Codex,
                mode: "oauth".into(),
                auth_url: String::new(),
                user_code: None,
                status: "pending".into(),
                error: None,
                account: None,
            })
            .await;
        sessions.cancel(session_id).await;
        let completed = sessions
            .complete(session_id, || {
                panic!("A cancelled login must never write account credentials")
            })
            .await
            .unwrap();
        assert!(!completed);
    }

    #[tokio::test]
    async fn callback_requires_matching_state_before_acknowledging() {
        use tokio::net::TcpStream;

        let (listener, port) = bind_loopback_listener(None).await.unwrap();
        let callback = tokio::spawn(wait_for_loopback_code(
            listener,
            "expected",
            "QuotoAI",
            "quotoai",
            "/auth/callback",
        ));
        for (state, status) in [("different", "400 Bad Request"), ("expected", "200 OK")] {
            let mut socket = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            socket.write_all(format!(
                "GET /auth/callback?code=fixture&state={state} HTTP/1.1\r\nHost: localhost\r\n\r\n"
            ).as_bytes()).await.unwrap();
            let mut response = String::new();
            socket.read_to_string(&mut response).await.unwrap();
            assert!(response.starts_with(&format!("HTTP/1.1 {status}")));
        }
        assert_eq!(callback.await.unwrap().unwrap(), "fixture");
    }

    #[tokio::test]
    async fn antigravity_oauth_callback_path_accepts_matching_state() {
        use tokio::net::TcpStream;

        let (listener, port) = bind_loopback_listener(None).await.unwrap();
        let callback = tokio::spawn(wait_for_loopback_code(
            listener,
            "agy-state",
            "QuotoAI",
            "quotoai",
            "/oauth-callback",
        ));
        let mut socket = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        socket
            .write_all(
                b"GET /oauth-callback?code=agy-code&state=agy-state HTTP/1.1\r\nHost: localhost\r\n\r\n",
            )
            .await
            .unwrap();
        let mut response = String::new();
        socket.read_to_string(&mut response).await.unwrap();
        assert!(response.starts_with("HTTP/1.1 200 OK"));
        assert_eq!(callback.await.unwrap().unwrap(), "agy-code");
    }

    #[test]
    fn pkce_generates_valid_base64url_pair() {
        let (verifier, challenge) = generate_pkce().unwrap();
        assert!(!verifier.is_empty());
        assert!(!challenge.is_empty());
        assert_ne!(verifier, challenge);
        assert!(!verifier.contains('='));
        assert!(!challenge.contains('='));
    }
}

/// Renders a bilingual acknowledgment. The app reports the final result
/// after exchanging the code and saving the account.
fn callback_response(success: bool, product_name: &str, deep_link_scheme: &str) -> String {
    let product_name = product_name
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    let deep_link_scheme = deep_link_scheme
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('\'', "");
    let (status, icon, color, title_en, title_zh, desc_en, desc_zh) = if success {
        (
            "200 OK",
            "&#10003;",
            "#10b981",
            "Authorization Callback Received",
            "收到授权回调",
            format!("Return to {product_name} to see the result."),
            format!("请返回 {product_name} 查看授权结果。"),
        )
    } else {
        (
            "400 Bad Request",
            "&#10005;",
            "#ef4444",
            "Authorization Failed",
            "授权失败",
            format!("Close this tab and retry in {product_name}."),
            format!("请关闭此页面，回到 {product_name} 重试。"),
        )
    };
    // OAuth opens in the OS browser, so window.close() is usually blocked.
    // "Return to app" focuses the matching profile via its deep link scheme.
    let body = format!(
        "<!doctype html><html lang='en'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width, initial-scale=1'><title>{product_name}</title>\
<script>\
function showCloseHint(){{var h=document.getElementById('h');if(h)h.style.display='block'}}\
function tryClose(){{window.close();setTimeout(showCloseHint,200)}}\
function returnToApp(){{window.location.href='{deep_link_scheme}://open';setTimeout(tryClose,400)}}\
</script>\
</head>\
<body style=\"margin:0;font-family:'Segoe UI',system-ui,-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;background:#10141c;color:#f1f5f9;display:grid;place-items:center;height:100vh\">\
<div style='text-align:center;max-width:420px;padding:0 24px'>\
<div style='width:56px;height:56px;border-radius:50%;margin:0 auto 18px;background:{color}22;color:{color};font-size:28px;line-height:56px'>{icon}</div>\
<h2 style='margin:0 0 4px;font-size:22px'>{title_en}</h2>\
<div style='color:#94a3b8;font-size:14px;margin-bottom:14px'>{title_zh}</div>\
<p style='margin:0;font-size:14px'>{desc_en}</p>\
<p style='margin:4px 0 22px;font-size:13px;color:#94a3b8'>{desc_zh}</p>\
<div style='display:flex;flex-direction:column;align-items:center;gap:10px'>\
<button type='button' onclick='returnToApp()' style='cursor:pointer;border:0;border-radius:8px;padding:10px 22px;font-size:14px;font-weight:600;background:#f1f5f9;color:#10141c'>Return to {product_name} · 回到应用</button>\
<button type='button' onclick='tryClose()' style='cursor:pointer;border:1px solid #475569;border-radius:8px;padding:9px 22px;font-size:13px;font-weight:600;background:transparent;color:#e2e8f0'>Close Page · 关闭页面</button>\
</div>\
<p id='h' style='display:none;margin-top:14px;font-size:12px;color:#94a3b8'>Your browser blocked auto-close — press Ctrl+W (Cmd+W on Mac).<br>浏览器限制自动关闭，请按 Ctrl+W（Mac 为 Cmd+W）手动关闭。</p>\
</div></body></html>"
    );
    format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{body}"
    )
}
