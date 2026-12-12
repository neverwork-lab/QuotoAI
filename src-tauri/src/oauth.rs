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

#[derive(Clone, Default)]
pub struct OAuthSessionManager {
    sessions: Arc<Mutex<HashMap<String, OAuthPendingSession>>>,
}

impl OAuthSessionManager {
    pub async fn insert(&self, session: OAuthPendingSession) {
        let mut guard = self.sessions.lock().await;
        guard.insert(session.session_id.clone(), session);
    }

    pub async fn get(&self, session_id: &str) -> Option<OAuthPendingSession> {
        let guard = self.sessions.lock().await;
        guard.get(session_id).cloned()
    }

    pub async fn update<F>(&self, session_id: &str, f: F)
    where
        F: FnOnce(&mut OAuthPendingSession),
    {
        let mut guard = self.sessions.lock().await;
        if let Some(s) = guard.get_mut(session_id) {
            f(s);
        }
    }

    pub async fn cancel(&self, session_id: &str) {
        self.update(session_id, |s| {
            if s.status == "pending" {
                s.status = "cancelled".into();
            }
        })
        .await;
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

/// Binds a localhost loopback listener and waits for one OAuth callback containing `code` and `state`.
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

pub async fn wait_for_loopback_code(
    listener: TcpListener,
    expected_state: &str,
) -> Result<String> {
    let (mut socket, _) = tokio::time::timeout(
        std::time::Duration::from_secs(300),
        listener.accept(),
    )
    .await
    .map_err(|_| AppError::OAuth("OAuth callback timed out after 5 minutes".into()))??;

    let mut buf = vec![0u8; 4096];
    let n = socket.read(&mut buf).await?;
    let req = String::from_utf8_lossy(&buf[..n]);
    let first_line = req.lines().next().unwrap_or_default();
    let path = first_line.split_whitespace().nth(1).unwrap_or("/");

    let parsed = url::Url::parse(&format!("http://localhost{path}"))
        .map_err(|e| AppError::OAuth(format!("Invalid callback URL: {e}")))?;

    let mut code = None;
    let mut state = None;
    let mut error = None;

    for (k, v) in parsed.query_pairs() {
        match k.as_ref() {
            "code" => code = Some(v.into_owned()),
            "state" => state = Some(v.into_owned()),
            "error" => error = Some(v.into_owned()),
            _ => {}
        }
    }

    let html = if error.is_some() || code.is_none() {
        "HTTP/1.1 400 Bad Request\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html><body style='font-family:sans-serif;background:#10141c;color:#f1f5f9;display:grid;place-items:center;height:100vh'><div><h2>Authorization Failed</h2><p>You can close this tab and retry in AI Accounts Manager.</p></div></body></html>"
    } else {
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html><body style='font-family:sans-serif;background:#10141c;color:#f1f5f9;display:grid;place-items:center;height:100vh'><div><h2>Authorization Successful</h2><p>You can close this tab and return to AI Accounts Manager.</p></div></body></html>"
    };
    let _ = socket.write_all(html.as_bytes()).await;
    let _ = socket.shutdown().await;

    if let Some(err) = error {
        return Err(AppError::OAuth(format!("Provider returned error: {err}")));
    }
    if state.as_deref() != Some(expected_state) {
        return Err(AppError::OAuth("OAuth state mismatch".into()));
    }
    code.ok_or_else(|| AppError::OAuth("Missing authorization code in callback".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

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
