//! Network proxy configuration, system/VPN auto-detection, and connectivity testing.

use std::collections::HashSet;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{AppError, Result};

const DEFAULT_CLIENT_TIMEOUT_SECS: u64 = 20;
const TEST_CLIENT_TIMEOUT_SECS: u64 = 8;
const PORT_PROBE_TIMEOUT_MS: u64 = 160;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NetworkProxyMode {
    #[default]
    System,
    Direct,
    Manual,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkProxyConfig {
    #[serde(default)]
    pub mode: NetworkProxyMode,
    #[serde(default)]
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyCandidate {
    pub url: String,
    pub label: String,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedProxyReport {
    pub system_proxy: Option<String>,
    pub candidates: Vec<ProxyCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub effective_proxy: Option<String>,
    pub error: Option<String>,
}

/// Parses `networkProxy` from stored UI preferences, falling back to `System` mode.
pub fn parse_from_preferences(preferences: Option<&Value>) -> NetworkProxyConfig {
    let Some(raw) = preferences.and_then(|prefs| prefs.get("networkProxy")) else {
        return NetworkProxyConfig::default();
    };
    serde_json::from_value::<NetworkProxyConfig>(raw.clone()).unwrap_or_default()
}

/// Normalizes a user-entered or OS-reported proxy string into an `http://` or `https://` URL.
pub fn normalize_proxy_url(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::Invalid("Proxy URL cannot be empty".into()));
    }

    // Windows Internet Settings can report per-protocol entries like
    // `http=127.0.0.1:7890;https=127.0.0.1:7890`.
    let candidate = extract_preferred_proxy_entry(trimmed);
    let with_scheme = if candidate.contains("://") {
        candidate.to_string()
    } else {
        format!("http://{candidate}")
    };

    let parsed = reqwest::Url::parse(&with_scheme)
        .map_err(|_| AppError::Invalid(format!("Invalid proxy URL: {trimmed}")))?;
    match parsed.scheme() {
        "http" | "https" => {}
        other => {
            return Err(AppError::Invalid(format!(
                "Unsupported proxy protocol '{other}'. Use http:// or https://"
            )));
        }
    }
    if parsed.host_str().is_none() {
        return Err(AppError::Invalid(format!(
            "Proxy URL is missing a host: {trimmed}"
        )));
    }
    Ok(parsed.as_str().trim_end_matches('/').to_string())
}

fn extract_preferred_proxy_entry(raw: &str) -> &str {
    if !raw.contains('=') {
        return raw;
    }
    let mut https_entry = None;
    let mut http_entry = None;
    let mut fallback = None;
    for part in raw.split(';') {
        let part = part.trim();
        if part.is_empty() {
            continue;
        }
        if let Some((proto, addr)) = part.split_once('=') {
            let addr = addr.trim();
            if addr.is_empty() {
                continue;
            }
            match proto.trim().to_ascii_lowercase().as_str() {
                "https" => https_entry = Some(addr),
                "http" => http_entry = Some(addr),
                _ => {
                    if fallback.is_none() {
                        fallback = Some(addr);
                    }
                }
            }
        }
    }
    https_entry.or(http_entry).or(fallback).unwrap_or(raw)
}

/// Builds a `reqwest::Client` honoring the requested proxy configuration.
pub fn build_http_client_with_timeout(
    config: &NetworkProxyConfig,
    timeout: Duration,
) -> Result<reqwest::Client> {
    let mut builder = reqwest::Client::builder().timeout(timeout);
    match config.mode {
        NetworkProxyMode::System => {
            // `system-proxy` feature is enabled in Cargo.toml, so default reqwest
            // builder automatically follows OS system proxy and HTTP(S)_PROXY env vars.
        }
        NetworkProxyMode::Direct => {
            builder = builder.no_proxy();
        }
        NetworkProxyMode::Manual => {
            let normalized = normalize_proxy_url(&config.url)?;
            let proxy = reqwest::Proxy::all(&normalized)
                .map_err(|err| AppError::Invalid(format!("Invalid proxy URL: {err}")))?;
            builder = builder.no_proxy().proxy(proxy);
        }
    }
    Ok(builder.build()?)
}

pub fn build_http_client(config: &NetworkProxyConfig) -> Result<reqwest::Client> {
    build_http_client_with_timeout(config, Duration::from_secs(DEFAULT_CLIENT_TIMEOUT_SECS))
}

fn detect_env_proxy() -> Option<String> {
    for key in ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"] {
        if let Ok(val) = std::env::var(key) {
            if let Ok(normalized) = normalize_proxy_url(&val) {
                return Some(normalized);
            }
        }
    }
    None
}

#[cfg(windows)]
fn detect_os_system_proxy() -> Option<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let enabled_out = std::process::Command::new("reg")
        .args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
            "/v",
            "ProxyEnable",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    let enabled_str = String::from_utf8_lossy(&enabled_out.stdout);
    if !enabled_str.contains("0x1") {
        return detect_env_proxy();
    }

    let server_out = std::process::Command::new("reg")
        .args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
            "/v",
            "ProxyServer",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    let server_str = String::from_utf8_lossy(&server_out.stdout);
    for line in server_str.lines() {
        if let Some(pos) = line.find("REG_SZ") {
            let value = line[pos + "REG_SZ".len()..].trim();
            if let Ok(normalized) = normalize_proxy_url(value) {
                return Some(normalized);
            }
        }
    }
    detect_env_proxy()
}

#[cfg(target_os = "macos")]
fn detect_os_system_proxy() -> Option<String> {
    let out = std::process::Command::new("scutil")
        .arg("--proxy")
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let mut http_enable = false;
    let mut http_host = None;
    let mut http_port = None;
    let mut https_enable = false;
    let mut https_host = None;
    let mut https_port = None;

    for line in text.lines() {
        let Some((k, v)) = line.split_once(':') else {
            continue;
        };
        let key = k.trim();
        let val = v.trim();
        match key {
            "HTTPEnable" => http_enable = val == "1",
            "HTTPProxy" => http_host = Some(val.to_string()),
            "HTTPPort" => http_port = Some(val.to_string()),
            "HTTPSEnable" => https_enable = val == "1",
            "HTTPSProxy" => https_host = Some(val.to_string()),
            "HTTPSPort" => https_port = Some(val.to_string()),
            _ => {}
        }
    }

    if https_enable {
        if let (Some(h), Some(p)) = (https_host, https_port) {
            if let Ok(url) = normalize_proxy_url(&format!("{h}:{p}")) {
                return Some(url);
            }
        }
    }
    if http_enable {
        if let (Some(h), Some(p)) = (http_host, http_port) {
            if let Ok(url) = normalize_proxy_url(&format!("{h}:{p}")) {
                return Some(url);
            }
        }
    }
    detect_env_proxy()
}

#[cfg(not(any(windows, target_os = "macos")))]
fn detect_os_system_proxy() -> Option<String> {
    detect_env_proxy()
}

const COMMON_VPN_PORTS: &[(u16, &str)] = &[
    (7897, "Clash Verge / Mihomo"),
    (7890, "Clash"),
    (10809, "v2rayN (HTTP)"),
    (10808, "v2rayN"),
    (20171, "v2rayA"),
    (6152, "Surge"),
    (8118, "Privoxy / Shadowrocket"),
    (1087, "ClashX / Shadowsocks"),
    (1080, "Local Proxy"),
];

async fn probe_local_port(port: u16) -> bool {
    let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
    tokio::time::timeout(
        Duration::from_millis(PORT_PROBE_TIMEOUT_MS),
        tokio::net::TcpStream::connect(addr),
    )
    .await
    .map(|res| res.is_ok())
    .unwrap_or(false)
}

#[tauri::command]
pub async fn detect_local_proxies() -> DetectedProxyReport {
    let system_proxy = tokio::task::spawn_blocking(detect_os_system_proxy)
        .await
        .ok()
        .flatten();

    let mut seen = HashSet::new();
    let mut candidates = Vec::new();

    if let Some(ref sys) = system_proxy {
        seen.insert(sys.clone());
        candidates.push(ProxyCandidate {
            url: sys.clone(),
            label: "System".into(),
            source: "system".into(),
        });
    }

    let mut handles = Vec::with_capacity(COMMON_VPN_PORTS.len());
    for &(port, label) in COMMON_VPN_PORTS {
        handles.push((port, label, tokio::spawn(probe_local_port(port))));
    }

    for (port, label, handle) in handles {
        if matches!(handle.await, Ok(true)) {
            let url = format!("http://127.0.0.1:{port}");
            if seen.insert(url.clone()) {
                candidates.push(ProxyCandidate {
                    url,
                    label: label.into(),
                    source: "local".into(),
                });
            }
        }
    }

    DetectedProxyReport {
        system_proxy,
        candidates,
    }
}

#[tauri::command]
pub async fn test_network_proxy(config: NetworkProxyConfig) -> ProxyTestResult {
    let effective_proxy = match config.mode {
        NetworkProxyMode::System => tokio::task::spawn_blocking(detect_os_system_proxy)
            .await
            .ok()
            .flatten(),
        NetworkProxyMode::Direct => None,
        NetworkProxyMode::Manual => match normalize_proxy_url(&config.url) {
            Ok(url) => Some(url),
            Err(err) => {
                return ProxyTestResult {
                    ok: false,
                    latency_ms: 0,
                    effective_proxy: None,
                    error: Some(err.to_string()),
                };
            }
        },
    };

    let client = match build_http_client_with_timeout(
        &config,
        Duration::from_secs(TEST_CLIENT_TIMEOUT_SECS),
    ) {
        Ok(client) => client,
        Err(err) => {
            return ProxyTestResult {
                ok: false,
                latency_ms: 0,
                effective_proxy,
                error: Some(err.to_string()),
            };
        }
    };

    let started = Instant::now();
    let probe = client
        .head("https://api.github.com")
        .header("User-Agent", "QuotoAI")
        .send()
        .await;

    let latency_ms = started.elapsed().as_millis() as u64;
    match probe {
        Ok(_) => ProxyTestResult {
            ok: true,
            latency_ms,
            effective_proxy,
            error: None,
        },
        Err(err) => ProxyTestResult {
            ok: false,
            latency_ms,
            effective_proxy,
            error: Some(err.to_string()),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_bare_host_and_windows_protocol_list() {
        assert_eq!(
            normalize_proxy_url("127.0.0.1:7897").unwrap(),
            "http://127.0.0.1:7897"
        );
        assert_eq!(
            normalize_proxy_url("  http://localhost:7890/ ").unwrap(),
            "http://localhost:7890"
        );
        assert_eq!(
            normalize_proxy_url("http=127.0.0.1:7890;https=127.0.0.1:7897").unwrap(),
            "http://127.0.0.1:7897"
        );
    }

    #[test]
    fn rejects_empty_or_unsupported_proxy_urls() {
        assert!(normalize_proxy_url("   ").is_err());
        assert!(normalize_proxy_url("ftp://127.0.0.1:21").is_err());
    }

    #[test]
    fn builds_http_clients_for_all_modes() {
        assert!(build_http_client(&NetworkProxyConfig::default()).is_ok());
        assert!(
            build_http_client(&NetworkProxyConfig {
                mode: NetworkProxyMode::Direct,
                url: String::new(),
            })
            .is_ok()
        );
        assert!(
            build_http_client(&NetworkProxyConfig {
                mode: NetworkProxyMode::Manual,
                url: "127.0.0.1:7897".into(),
            })
            .is_ok()
        );
    }

    #[test]
    fn parses_proxy_from_preferences_with_safe_fallback() {
        let prefs = serde_json::json!({
            "networkProxy": { "mode": "manual", "url": "http://127.0.0.1:7890" }
        });
        let parsed = parse_from_preferences(Some(&prefs));
        assert_eq!(parsed.mode, NetworkProxyMode::Manual);
        assert_eq!(parsed.url, "http://127.0.0.1:7890");

        let fallback = parse_from_preferences(None);
        assert_eq!(fallback.mode, NetworkProxyMode::System);
    }
}
