//! Antigravity local session import and quota summaries grouped by model family.

pub(crate) mod browser;
#[cfg(windows)]
pub(crate) mod desktop;
mod quota;
mod quota_parse;
#[cfg(windows)]
mod state_db;

pub use quota::{fetch_membership, fetch_quota};
pub(crate) use quota_parse::normalize_cached_quota;
pub use quota_parse::{
    parse_available_models_quota, parse_cloudcode_quota, parse_unified_model_buckets,
};

use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::Value;

use crate::domain::{AccountRecord, BillingCycle, BillingInfo, CurrencyCode, ProviderKind};
use crate::error::{AppError, Result};
use crate::providers::decode_jwt_claims;

const KEYRING_SERVICE: &str = "gemini";
pub(super) const KEYRING_USER: &str = "antigravity";
const KEYRING_PREFIX: &str = "go-keyring-base64:";
pub(crate) const QUOTA_GRANT_KEY: &str = "quotoai_quota_grant";
/// Fallback when the installed Antigravity version cannot be read.
/// The Cloud Code backend silently drops the Gemini quota group for stale client versions,
/// so the User-Agent must carry the real installed version (same approach as OrbitSwitch, MIT).
const FALLBACK_HUB_VERSION: &str = "44.9.1";

fn installed_version() -> Option<String> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(local) = dirs::data_local_dir() {
        candidates.push(
            local
                .join("Programs")
                .join("antigravity")
                .join("resources")
                .join("app.asar"),
        );
        candidates.push(
            local
                .join("Programs")
                .join("Antigravity")
                .join("resources")
                .join("app.asar"),
        );
        candidates.push(local.join("Programs").join("antigravity").join("version"));
    }
    for env_var in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(root) = std::env::var_os(env_var).map(PathBuf::from) {
            candidates.push(root.join("Antigravity").join("resources").join("app.asar"));
            candidates.push(root.join("antigravity").join("resources").join("app.asar"));
            candidates.push(root.join("Antigravity").join("version"));
        }
    }
    candidates.push(PathBuf::from(
        "/Applications/Antigravity.app/Contents/Resources/app.asar",
    ));
    candidates.push(PathBuf::from(
        "/Applications/Antigravity.app/Contents/Resources/version",
    ));
    candidates.push(PathBuf::from("/opt/Antigravity/version"));
    candidates.push(PathBuf::from("/usr/share/antigravity/version"));
    candidates
        .into_iter()
        .filter_map(|p| {
            if p.extension().is_some_and(|extension| extension == "asar") {
                version_from_asar(&p)
            } else {
                fs::read_to_string(p).ok()
            }
        })
        .map(|s| s.trim().to_owned())
        .find(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit() || c == '.'))
}

fn version_from_asar(path: &std::path::Path) -> Option<String> {
    let mut file = fs::File::open(path).ok()?;
    let mut prefix = [0u8; 16];
    file.read_exact(&mut prefix).ok()?;
    let word = |i| u32::from_le_bytes(prefix[i..i + 4].try_into().unwrap());
    let header_size = word(4);
    let json_size = word(12);
    if word(0) != 4
        || !(8..=4 * 1024 * 1024).contains(&header_size)
        || word(8) != header_size - 4
        || json_size == 0
        || json_size > header_size - 8
    {
        return None;
    }
    let mut header = vec![0; json_size as usize];
    file.read_exact(&mut header).ok()?;
    let header: Value = serde_json::from_slice(&header).ok()?;
    let entry = &header["files"]["package.json"];
    let size = entry["size"].as_u64()?;
    if size == 0 || size > 64 * 1024 {
        return None;
    }
    let offset = entry["offset"]
        .as_str()?
        .parse::<u64>()
        .ok()?
        .checked_add(8 + u64::from(header_size))?;
    if offset.checked_add(size)? > file.seek(SeekFrom::End(0)).ok()? {
        return None;
    }
    file.seek(SeekFrom::Start(offset)).ok()?;
    let mut package = vec![0; size as usize];
    file.read_exact(&mut package).ok()?;
    let package: Value = serde_json::from_slice(&package).ok()?;
    let version = package["version"].as_str()?;
    (version.starts_with(|c: char| c.is_ascii_digit())
        && version
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'+')))
    .then(|| version.to_owned())
}

pub(super) fn cloudcode_ua() -> String {
    format!(
        "QuotoAI/0.1.0 (antigravity/hub/{})",
        installed_version().unwrap_or_else(|| FALLBACK_HUB_VERSION.into())
    )
}

fn keyring_entry() -> Result<keyring::Entry> {
    #[cfg(target_os = "windows")]
    {
        windows_keyring_entry(KEYRING_USER)
    }
    #[cfg(not(target_os = "windows"))]
    {
        keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER)
            .map_err(|e| AppError::Invalid(format!("Keyring init failed: {e}")))
    }
}

#[cfg(windows)]
pub(super) fn windows_keyring_entry(user: &str) -> Result<keyring::Entry> {
    keyring::Entry::new_with_target(&format!("{KEYRING_SERVICE}:{user}"), KEYRING_SERVICE, user)
        .map_err(|error| AppError::Invalid(format!("Antigravity keyring: {error}")))
}

pub(super) fn fallback_token_path() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".gemini").join("jetski-standalone-oauth-token"))
}

fn read_live_raw() -> Result<String> {
    #[cfg(windows)]
    if desktop::uses_unified_session()? {
        return desktop::read_unified_session();
    }
    read_legacy_raw()
}

pub(super) fn read_legacy_keyring_raw() -> Option<String> {
    let entry = keyring_entry().ok()?;
    // go-keyring on Windows stores raw UTF-8 bytes in the credential blob
    if let Ok(bytes) = entry.get_secret()
        && let Ok(s) = String::from_utf8(bytes)
        && !s.trim().is_empty()
    {
        return Some(s);
    }
    if let Ok(s) = entry.get_password()
        && !s.trim().is_empty()
    {
        return Some(s);
    }
    None
}

pub(super) fn read_legacy_file_raw() -> Option<String> {
    let path = fallback_token_path()?;
    let s = fs::read_to_string(path).ok()?;
    (!s.trim().is_empty()).then_some(s)
}

fn read_legacy_raw() -> Result<String> {
    if let Some(raw) = read_legacy_keyring_raw().or_else(read_legacy_file_raw) {
        return Ok(raw);
    }
    Err(AppError::NotFound(
        "No active Antigravity OAuth session found in OS keyring or ~/.gemini".into(),
    ))
}

pub fn encode_keyring_value(bundle: &Value) -> Result<String> {
    let json = serde_json::to_string(bundle)?;
    if cfg!(target_os = "macos") {
        Ok(format!("{KEYRING_PREFIX}{}", STANDARD.encode(json)))
    } else {
        Ok(json)
    }
}

/// Accepts both wrapped and plain JSON values so older local sessions can be read.
pub fn decode_keyring_value(raw: &str) -> Result<Value> {
    let trimmed = raw.trim();
    if let Some(encoded) = trimmed.strip_prefix(KEYRING_PREFIX) {
        let bytes = STANDARD
            .decode(encoded)
            .map_err(|e| AppError::Invalid(format!("Invalid base64 keyring value: {e}")))?;
        Ok(serde_json::from_slice(&bytes)?)
    } else {
        Ok(serde_json::from_str(trimmed)?)
    }
}

pub fn import_local() -> Result<(AccountRecord, Value)> {
    let raw = read_live_raw()?;
    let bundle = decode_keyring_value(&raw)?;
    account_from_bundle(&bundle, true)
}

fn account_id(email: &str, bundle: &Value) -> String {
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    if email.eq_ignore_ascii_case("antigravity@gmail.com") {
        // A provisional record must not merge different unresolved sessions.
        hash.update(b"pending:");
        hash.update(
            bundle["token"]["refresh_token"]
                .as_str()
                .unwrap_or_default(),
        );
    } else {
        hash.update(email.trim().to_ascii_lowercase());
    }
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
    format!("antigravity-v2-{}", URL_SAFE_NO_PAD.encode(hash.finalize()))
}

fn is_default_name(name: &str, email: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("antigravity") {
        return true;
    }
    let prefix = email.split('@').next().unwrap_or("");
    (!prefix.is_empty() && trimmed.eq_ignore_ascii_case(prefix))
        || trimmed.eq_ignore_ascii_case(email)
}

fn extract_display_name(claims: &Value, email: &str) -> Option<String> {
    let direct = claims["name"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let candidate = direct.or_else(|| {
        let given = claims["given_name"].as_str().map(str::trim).unwrap_or("");
        let family = claims["family_name"].as_str().map(str::trim).unwrap_or("");
        let combined = format!("{given} {family}").trim().to_owned();
        (!combined.is_empty()).then_some(combined)
    })?;
    if candidate.eq_ignore_ascii_case(email) {
        return None;
    }
    Some(candidate)
}

pub fn account_from_bundle(bundle: &Value, is_current: bool) -> Result<(AccountRecord, Value)> {
    // Discovery can return a provisional identity. The account workflow can
    // resolve it once it has an HTTP client.
    let mut email = bundle["id_token_email"]
        .as_str()
        .filter(|e| e.contains('@'))
        .unwrap_or("antigravity@gmail.com")
        .to_owned();
    let mut display_name = bundle["id_token_name"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    if let Some(id_token) = bundle["id_token"].as_str()
        && let Ok(claims) = decode_jwt_claims(id_token)
    {
        if let Some(e) = claims["email"].as_str() {
            email = e.to_owned();
        }
        if display_name.is_none() {
            display_name = extract_display_name(&claims, &email);
        }
    }

    let id = account_id(&email, bundle);
    let name = display_name
        .filter(|n| !n.eq_ignore_ascii_case(&email))
        .unwrap_or_else(|| email.split('@').next().unwrap_or("Antigravity").to_owned());

    let account = AccountRecord {
        id,
        provider: ProviderKind::Antigravity,
        name,
        email,
        plan: String::new(),
        billing: BillingInfo {
            currency: CurrencyCode::NONE,
            custom_currency_symbol: None,
            amount: 0.0,
            cycle: BillingCycle::Monthly,
            custom_cycle_label: None,
        },
        renewal_date: String::new(),
        is_current,
        bars: Vec::new(),
        reset_time_iso: None,
        reset_time_label: String::new(),
        stale: false,
        auth_expired: false,
        last_error: None,
    };

    Ok((account, bundle.clone()))
}

/// Resolves the real Google account email & display name via `/oauth2/v3/userinfo` when
/// email is a placeholder or when the display name has not been backfilled yet.
pub async fn resolve_userinfo(http: &reqwest::Client, acc: &mut AccountRecord, secret: &mut Value) {
    let needs_email = acc.email == "antigravity@gmail.com";
    let needs_name =
        is_default_name(&acc.name, &acc.email) && secret.get("id_token_name").is_none();
    if !needs_email && !needs_name {
        return;
    }

    // Fast path: check if id_token already carries a display name locally.
    if !needs_email
        && let Some(id_token) = secret["id_token"].as_str()
        && let Ok(claims) = decode_jwt_claims(id_token)
        && let Some(display_name) = extract_display_name(&claims, &acc.email)
    {
        acc.name = display_name.clone();
        if let Some(obj) = secret.as_object_mut() {
            obj.insert("id_token_name".into(), Value::String(display_name));
        }
        return;
    }

    let Some(access_token) = secret["token"]["access_token"]
        .as_str()
        .filter(|t| !t.is_empty())
        .or_else(|| {
            secret[QUOTA_GRANT_KEY]["access_token"]
                .as_str()
                .filter(|t| !t.is_empty())
        })
    else {
        return;
    };
    let Ok(resp) = http
        .get("https://www.googleapis.com/oauth2/v3/userinfo")
        .bearer_auth(access_token)
        .send()
        .await
    else {
        return;
    };
    if !resp.status().is_success() {
        return;
    }
    let Ok(info) = resp.json::<Value>().await else {
        return;
    };
    if needs_email && let Some(email) = info["email"].as_str().filter(|e| e.contains('@')) {
        acc.email = email.to_owned();
        acc.id = account_id(email, secret);
        if let Some(obj) = secret.as_object_mut() {
            obj.insert("id_token_email".into(), Value::String(email.to_owned()));
        }
    }
    let display_name = extract_display_name(&info, &acc.email);
    if let Some(obj) = secret.as_object_mut() {
        obj.insert(
            "id_token_name".into(),
            Value::String(display_name.clone().unwrap_or_default()),
        );
    }
    if is_default_name(&acc.name, &acc.email) {
        if let Some(display_name) = display_name {
            acc.name = display_name;
        } else if needs_email {
            acc.name = acc
                .email
                .split('@')
                .next()
                .unwrap_or("Antigravity")
                .to_owned();
        }
    }
}

/// Returns the live Antigravity refresh_token from OS keyring / fallback file for offline matching.
pub fn live_refresh_token() -> Option<String> {
    let raw = read_live_raw().ok()?;
    let bundle = decode_keyring_value(&raw).ok()?;
    bundle["token"]["refresh_token"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}
