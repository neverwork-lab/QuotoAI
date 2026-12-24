//! Antigravity local session import and quota summaries grouped by model family.

pub(crate) mod browser;
#[cfg(windows)]
pub(crate) mod desktop;

use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::Value;

use crate::domain::{
    AccountRecord, BillingCycle, BillingInfo, CurrencyCode, ProviderKind, QuotaBar,
};
use crate::error::{AppError, Result};
use crate::providers::{QuotaRefresh, decode_jwt_claims};

const KEYRING_SERVICE: &str = "gemini";
const KEYRING_USER: &str = "antigravity";
const KEYRING_PREFIX: &str = "go-keyring-base64:";
pub(crate) const QUOTA_GRANT_KEY: &str = "quotoai_quota_grant";
const CLOUDCODE_QUOTA_URL: &str =
    "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary";
const CLOUDCODE_PLAN_URL: &str =
    "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist";
const CLOUDCODE_MODELS_URLS: [&str; 2] = [
    "https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels",
    "https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels",
];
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

fn cloudcode_ua() -> String {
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
fn windows_keyring_entry(user: &str) -> Result<keyring::Entry> {
    keyring::Entry::new_with_target(&format!("{KEYRING_SERVICE}:{user}"), KEYRING_SERVICE, user)
        .map_err(|error| AppError::Invalid(format!("Antigravity keyring: {error}")))
}

fn fallback_token_path() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".gemini").join("jetski-standalone-oauth-token"))
}

fn read_live_raw() -> Result<String> {
    #[cfg(windows)]
    if desktop::uses_unified_session()? {
        return desktop::read_unified_session();
    }
    read_legacy_raw()
}

fn read_legacy_keyring_raw() -> Option<String> {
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

fn read_legacy_file_raw() -> Option<String> {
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
    if let Some(id_token) = bundle["id_token"].as_str() {
        if let Ok(claims) = decode_jwt_claims(id_token) {
            if let Some(e) = claims["email"].as_str() {
                email = e.to_owned();
            }
            if display_name.is_none() {
                display_name = extract_display_name(&claims, &email);
            }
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

fn needs_weekly(bars: &[QuotaBar]) -> bool {
    bars.is_empty()
        || [GEMINI_QUOTA, CLAUDE_GPT_QUOTA].iter().any(|keys| {
            bars.iter().any(|bar| bar.label_key == keys[0])
                && !bars.iter().any(|bar| bar.label_key == keys[1])
        })
}

fn merge_windows(bars: &mut Vec<QuotaBar>, additional: Vec<QuotaBar>) {
    for bar in additional {
        if !bars.iter().any(|old| old.label_key == bar.label_key) {
            bars.push(bar);
        }
    }
    bars.sort_by_key(|bar| match bar.label_key.as_str() {
        "agGemini5h" => 0,
        "agGeminiWeekly" => 1,
        "agClaude5h" => 2,
        _ => 3,
    });
}

pub async fn fetch_quota(http: &reqwest::Client, secret: &mut Value) -> Result<QuotaRefresh> {
    if let Some(updated) = browser::refresh_if_needed(http, secret).await? {
        *secret = updated;
    }
    let mut probe = match fetch_session_quota_probe(http, secret).await {
        Ok(probe) => probe,
        Err(error @ AppError::ProviderHttp { status: 403, .. }) => {
            if secret["unified"].as_bool() == Some(true)
                && let Some(quota) = try_legacy_quota_grants(http, secret).await
            {
                return Ok(quota);
            }
            let Some(access) = secret["token"]["access_token"].as_str() else {
                return Err(error);
            };
            let agent = cloudcode_ua();
            let metadata = fetch_metadata(http, access, &agent).await;
            let (bars, reset_time_iso, reset_time_label) = fetch_available_models_quota(
                http,
                access,
                metadata.as_ref().and_then(project_id),
                &agent,
            )
            .await;
            if bars.is_empty() {
                return Err(error);
            }
            return Ok(QuotaRefresh {
                bars,
                reset_time_iso,
                reset_time_label,
                updated_secret: None,
                updated_plan: metadata.as_ref().and_then(parse_plan),
                updated_renewal_date: None,
            });
        }
        Err(error) => return Err(error),
    };
    if !needs_weekly(&probe.quota.bars) {
        return Ok(probe.quota);
    }

    // A unified grant can return per-model data only. Reuse a non-unified quota
    // grant if it belongs to this account, without replacing the switch grant.
    if secret["unified"].as_bool() == Some(true)
        && let Some(legacy_quota) = try_legacy_quota_grants(http, secret).await
    {
        if probe
            .quota
            .updated_plan
            .as_deref()
            .is_none_or(str::is_empty)
        {
            probe
                .quota
                .updated_plan
                .clone_from(&legacy_quota.updated_plan);
        }
        if probe.quota.bars.is_empty() {
            return Ok(QuotaRefresh {
                updated_plan: probe.quota.updated_plan,
                ..legacy_quota
            });
        }
        merge_windows(&mut probe.quota.bars, legacy_quota.bars);
    }
    if !probe.quota.bars.is_empty() {
        return Ok(probe.quota);
    }

    let mut fallback = probe
        .summary_body
        .as_ref()
        .map(parse_unified_model_buckets)
        .unwrap_or_else(|| (Vec::new(), None, String::new()));
    if fallback.0.is_empty()
        && let Some(access_token) = secret["token"]["access_token"].as_str()
    {
        fallback = fetch_available_models_quota(
            http,
            access_token,
            probe.project.as_deref(),
            &cloudcode_ua(),
        )
        .await;
    }
    if !fallback.0.is_empty() {
        probe.quota.bars = fallback.0;
        probe.quota.reset_time_iso = fallback.1;
        probe.quota.reset_time_label = fallback.2;
    }
    Ok(probe.quota)
}

struct SessionQuotaProbe {
    quota: QuotaRefresh,
    summary_body: Option<Value>,
    project: Option<String>,
}

async fn try_legacy_quota_grants(
    http: &reqwest::Client,
    secret: &mut Value,
) -> Option<QuotaRefresh> {
    let current_rt = secret["token"]["refresh_token"].as_str().map(str::to_owned);
    let candidates = [
        secret
            .get(QUOTA_GRANT_KEY)
            .cloned()
            .filter(Value::is_object),
        read_legacy_keyring_raw().and_then(|raw| decode_keyring_value(&raw).ok()),
        read_legacy_file_raw().and_then(|raw| decode_keyring_value(&raw).ok()),
    ];

    for mut candidate in candidates.into_iter().flatten() {
        if candidate["unified"].as_bool() == Some(true) {
            continue;
        }
        let candidate_rt = candidate["token"]["refresh_token"].as_str();
        if current_rt.is_some() && candidate_rt == current_rt.as_deref() {
            continue;
        }
        if let Ok(Some(refreshed)) = browser::refresh_if_needed(http, &candidate).await {
            candidate = refreshed;
        }
        if let Ok((mut acc, _)) = account_from_bundle(&candidate, false)
            && acc.email == "antigravity@gmail.com"
        {
            resolve_userinfo(http, &mut acc, &mut candidate).await;
        }
        if !can_use_legacy_quota(secret, &candidate) {
            continue;
        }
        if let Ok(legacy_probe) = fetch_session_quota_probe(http, &candidate).await
            && !legacy_probe.quota.bars.is_empty()
        {
            if let Some(obj) = candidate.as_object_mut() {
                obj.remove(QUOTA_GRANT_KEY);
            }
            if let Some(obj) = secret.as_object_mut() {
                obj.insert(QUOTA_GRANT_KEY.into(), candidate);
            }
            return Some(legacy_probe.quota);
        }
    }
    None
}

fn can_use_legacy_quota(current: &Value, legacy: &Value) -> bool {
    const UNKNOWN_EMAIL: &str = "antigravity@gmail.com";
    let Ok((current, _)) = account_from_bundle(current, false) else {
        return false;
    };
    let Ok((legacy_account, _)) = account_from_bundle(legacy, false) else {
        return false;
    };
    legacy["unified"].as_bool() != Some(true)
        && !current.email.eq_ignore_ascii_case(UNKNOWN_EMAIL)
        && current.email.eq_ignore_ascii_case(&legacy_account.email)
}

async fn fetch_session_quota_probe(
    http: &reqwest::Client,
    secret: &Value,
) -> Result<SessionQuotaProbe> {
    let user_agent = cloudcode_ua();
    let access_token = secret["token"]["access_token"]
        .as_str()
        .ok_or_else(|| AppError::AuthExpired("antigravity".into()))?;

    let resp = http
        .post(CLOUDCODE_QUOTA_URL)
        .header("User-Agent", &user_agent)
        .bearer_auth(access_token)
        .json(&serde_json::json!({}))
        .send()
        .await?;

    if resp.status().as_u16() == 401 {
        return Err(AppError::AuthExpired("antigravity".into()));
    }
    if !resp.status().is_success() {
        return Err(AppError::ProviderHttp {
            endpoint: "antigravity/retrieveUserQuotaSummary".into(),
            status: resp.status().as_u16(),
        });
    }

    let body: Value = resp.json().await?;
    if !body["groups"].is_array() {
        return Err(AppError::Invalid(
            "Antigravity quota summary is missing groups".into(),
        ));
    }
    let mut summary = parse_cloudcode_quota(&body);
    let mut summary_body = Some(body);
    let metadata = fetch_metadata(http, access_token, &user_agent).await;
    let updated_plan = metadata.as_ref().and_then(parse_plan);
    let project = metadata.as_ref().and_then(project_id).map(str::to_owned);
    if needs_weekly(&summary.0) {
        let payload = project.as_deref().map_or_else(
            || serde_json::json!({}),
            |id| serde_json::json!({"project": id}),
        );
        for url in [
            CLOUDCODE_QUOTA_URL,
            "https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary",
        ] {
            if url == CLOUDCODE_QUOTA_URL && project.is_none() {
                continue;
            }
            let Ok(response) = http
                .post(url)
                .header("User-Agent", &user_agent)
                .bearer_auth(access_token)
                .json(&payload)
                .send()
                .await
                .and_then(reqwest::Response::error_for_status)
            else {
                continue;
            };
            if let Ok(data) = response.json::<Value>().await {
                let extra = parse_cloudcode_quota(&data);
                if summary.0.is_empty() {
                    summary = extra;
                    if !summary.0.is_empty()
                        || summary_body
                            .as_ref()
                            .is_none_or(|b| parse_unified_model_buckets(b).0.is_empty())
                    {
                        summary_body = Some(data);
                    }
                } else {
                    merge_windows(&mut summary.0, extra.0);
                }
                if !needs_weekly(&summary.0) && !summary.0.is_empty() {
                    break;
                }
            }
        }
    }
    let (bars, reset_time_iso, reset_time_label) = summary;

    Ok(SessionQuotaProbe {
        quota: QuotaRefresh {
            bars,
            reset_time_iso,
            reset_time_label,
            updated_secret: None,
            updated_plan,
            // Google One / Antigravity plan APIs do not expose a stable renewal date.
            updated_renewal_date: None,
        },
        summary_body,
        project,
    })
}

async fn fetch_available_models_quota(
    http: &reqwest::Client,
    access_token: &str,
    project: Option<&str>,
    user_agent: &str,
) -> (Vec<QuotaBar>, Option<String>, String) {
    let payload = project.map_or_else(
        || serde_json::json!({}),
        |id| serde_json::json!({ "project": id }),
    );
    for url in CLOUDCODE_MODELS_URLS {
        let Ok(response) = http
            .post(url)
            .header("User-Agent", user_agent)
            .bearer_auth(access_token)
            .json(&payload)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
        else {
            continue;
        };
        if let Ok(body) = response.json::<Value>().await {
            let parsed = parse_available_models_quota(&body);
            if !parsed.0.is_empty() {
                return parsed;
            }
        }
    }
    (Vec::new(), None, String::new())
}

pub async fn fetch_membership(http: &reqwest::Client, secret: &Value) -> Option<String> {
    let access_token = secret["token"]["access_token"].as_str()?;
    parse_plan(&fetch_metadata(http, access_token, &cloudcode_ua()).await?)
}

fn project_id(body: &Value) -> Option<&str> {
    let project = &body["cloudaicompanionProject"];
    project
        .as_str()
        .or_else(|| project["id"].as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

async fn fetch_metadata(
    http: &reqwest::Client,
    access_token: &str,
    user_agent: &str,
) -> Option<Value> {
    let mut best = None;
    for url in [
        CLOUDCODE_PLAN_URL,
        "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist",
    ] {
        let Ok(resp) = http
            .post(url)
            .header("User-Agent", user_agent)
            .bearer_auth(access_token)
            .json(&serde_json::json!({ "metadata": { "ideType": "ANTIGRAVITY" } }))
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
        else {
            continue;
        };
        let Ok(mut data) = resp.json::<Value>().await else {
            continue;
        };
        if parse_plan(&data).is_some_and(|p| !p.is_empty()) {
            if project_id(&data).is_none()
                && let Some(project) = best.as_ref().and_then(project_id)
            {
                data["cloudaicompanionProject"] = Value::String(project.to_owned());
            }
            return Some(data);
        }
        if best.is_none() || project_id(&data).is_some() {
            best = Some(data);
        }
    }
    best
}

fn parse_plan(body: &Value) -> Option<String> {
    for tier in [&body["paidTier"], &body["currentTier"]] {
        for raw in [tier.as_str(), tier["id"].as_str(), tier["name"].as_str()]
            .into_iter()
            .flatten()
        {
            let id = raw.trim().to_ascii_lowercase();
            let words: Vec<_> = id.split(|c: char| !c.is_ascii_alphanumeric()).collect();
            if words.contains(&"ultra") {
                return Some("AI Ultra".into());
            }
            if words.contains(&"plus") {
                return Some("AI Plus".into());
            }
            if words.contains(&"pro") {
                return Some("AI Pro".into());
            }
            if matches!(id.as_str(), "free" | "free-tier") {
                return Some("Free".into());
            }
        }
    }
    if body["allowedTiers"].is_array() {
        // Eligible products do not establish the user's active subscription.
        Some(String::new())
    } else {
        None
    }
}

pub fn parse_cloudcode_quota(body: &Value) -> (Vec<QuotaBar>, Option<String>, String) {
    let groups = body["groups"].as_array().cloned().unwrap_or_default();
    let mut bars: Vec<QuotaBar> = Vec::new();
    let mut short_reset = None;
    let mut weekly_reset = None;

    for g in &groups {
        let group_family = quota_family(g["displayName"].as_str().unwrap_or(""));
        let Some(buckets) = g["buckets"].as_array() else {
            continue;
        };

        // Emit 5h before weekly within each group when both are present.
        let mut group_entries: Vec<(&'static str, bool, &Value)> = Vec::new();
        for bucket in buckets {
            let Some((key, is_short)) = resolve_windowed_bucket(group_family, bucket) else {
                continue;
            };
            if group_entries
                .iter()
                .all(|(existing, _, _)| *existing != key)
            {
                group_entries.push((key, is_short, bucket));
            }
        }
        group_entries.sort_by_key(|(key, _, _)| match *key {
            "agGemini5h" => 0,
            "agGeminiWeekly" => 1,
            "agClaude5h" => 2,
            "agClaudeWeekly" => 3,
            _ => 4,
        });

        for (key, is_short, bucket) in group_entries {
            if bars.iter().any(|existing| existing.label_key == key) {
                continue;
            }
            // proto3 JSON omits zero values, so a missing fraction means exhausted.
            let frac = bucket["remainingFraction"]
                .as_f64()
                .unwrap_or(0.0)
                .clamp(0.0, 1.0);
            let reset_time = bucket["resetTime"].as_str().and_then(|iso| {
                chrono::DateTime::parse_from_rfc3339(iso)
                    .ok()
                    .map(|time| (iso, time))
            });
            bars.push(QuotaBar {
                label_key: key.to_owned(),
                remaining_pct: (frac * 100.0).round() as u8,
                reset_time_iso: reset_time.as_ref().map(|(iso, _)| (*iso).to_owned()),
            });
            let reset = if is_short {
                &mut short_reset
            } else {
                &mut weekly_reset
            };
            if reset.is_none() {
                *reset = reset_time;
            }
        }
    }

    // Preserve the account summary timestamp for compatibility with older clients.
    let Some((iso, time)) = short_reset.or(weekly_reset) else {
        return (bars, None, String::new());
    };
    let label = time
        .with_timezone(&chrono::Local)
        .format("%m-%d %H:%M")
        .to_string();
    (bars, Some(iso.to_owned()), label)
}

fn resolve_windowed_bucket(
    group_family: Option<[&'static str; 2]>,
    bucket: &Value,
) -> Option<(&'static str, bool)> {
    let bucket_id = bucket["bucketId"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if matches!(bucket_id.as_str(), "argon" | "argon:5h" | "argon:weekly")
        || bucket_id.starts_with("gemini-argon")
    {
        return None;
    }

    let window = bucket["window"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let is_short = if matches!(window.as_str(), "5h" | "hour") {
        true
    } else if matches!(window.as_str(), "weekly" | "week" | "7d") {
        false
    } else if window.is_empty() && (bucket_id.ends_with("-5h") || bucket_id.ends_with(":5h")) {
        true
    } else if window.is_empty()
        && (bucket_id.ends_with("-weekly")
            || bucket_id.ends_with(":weekly")
            || bucket_id.ends_with("-7d")
            || bucket_id.ends_with(":7d"))
    {
        false
    } else {
        return None;
    };

    let family = group_family.or_else(|| {
        if bucket_id.starts_with("gemini-") || bucket_id.starts_with("gemini:") {
            Some(GEMINI_QUOTA)
        } else if bucket_id.starts_with("3p-")
            || bucket_id.starts_with("3p:")
            || bucket_id.starts_with("claude-")
            || bucket_id.starts_with("claude:")
            || bucket_id.starts_with("gpt-")
            || bucket_id.starts_with("gpt:")
        {
            Some(CLAUDE_GPT_QUOTA)
        } else {
            None
        }
    })?;

    Some((if is_short { family[0] } else { family[1] }, is_short))
}

const GEMINI_QUOTA: [&str; 2] = ["agGemini5h", "agGeminiWeekly"];
const CLAUDE_GPT_QUOTA: [&str; 2] = ["agClaude5h", "agClaudeWeekly"];

fn quota_family(label: &str) -> Option<[&'static str; 2]> {
    let label = label.trim().to_ascii_lowercase();
    if label.starts_with("gemini") {
        Some(GEMINI_QUOTA)
    } else if label.starts_with("claude") || label.starts_with("gpt") {
        Some(CLAUDE_GPT_QUOTA)
    } else {
        None
    }
}

pub(crate) fn normalize_cached_quota(bars: &mut Vec<QuotaBar>) {
    bars.retain(|bar| {
        GEMINI_QUOTA.contains(&bar.label_key.as_str())
            || CLAUDE_GPT_QUOTA.contains(&bar.label_key.as_str())
    });
}

#[derive(Default)]
struct FamilyQuotaAggregate {
    min_pct: Option<u8>,
    earliest_reset: Option<(String, chrono::DateTime<chrono::FixedOffset>)>,
}

impl FamilyQuotaAggregate {
    fn observe(&mut self, pct: u8, reset_iso: Option<&str>) {
        self.min_pct = Some(self.min_pct.map_or(pct, |prev| prev.min(pct)));
        if let Some(iso) = reset_iso
            && let Ok(parsed) = chrono::DateTime::parse_from_rfc3339(iso)
        {
            let replace = self
                .earliest_reset
                .as_ref()
                .is_none_or(|(_, existing)| parsed < *existing);
            if replace {
                self.earliest_reset = Some((iso.to_owned(), parsed));
            }
        }
    }

    fn into_bar(self, label_key: &str) -> Option<QuotaBar> {
        let remaining_pct = self.min_pct?;
        Some(QuotaBar {
            label_key: label_key.to_owned(),
            remaining_pct,
            reset_time_iso: self.earliest_reset.map(|(iso, _)| iso),
        })
    }
}

fn family_from_model_name(name: &str) -> Option<&'static str> {
    let lower = name.trim().to_ascii_lowercase();
    if lower.is_empty()
        || lower.contains("-disabled")
        || lower.ends_with("_disabled")
        || lower == "gemini-flash-worker-agy"
        || lower.starts_with("chat_")
    {
        return None;
    }
    if lower.contains("gemini") {
        Some("agGemini5h")
    } else if lower.contains("claude") || lower.contains("gpt") {
        Some("agClaude5h")
    } else {
        None
    }
}

fn finish_family_aggregate(
    gemini: FamilyQuotaAggregate,
    claude: FamilyQuotaAggregate,
) -> (Vec<QuotaBar>, Option<String>, String) {
    let mut earliest = gemini.earliest_reset.clone();
    if let Some((iso, dt)) = &claude.earliest_reset
        && earliest
            .as_ref()
            .is_none_or(|(_, existing)| *dt < *existing)
    {
        earliest = Some((iso.clone(), *dt));
    }
    let mut bars = Vec::new();
    if let Some(bar) = gemini.into_bar("agGemini5h") {
        bars.push(bar);
    }
    if let Some(bar) = claude.into_bar("agClaude5h") {
        bars.push(bar);
    }
    let Some((iso, time)) = earliest else {
        return (bars, None, String::new());
    };
    let label = time
        .with_timezone(&chrono::Local)
        .format("%m-%d %H:%M")
        .to_string();
    (bars, Some(iso), label)
}

/// Aggregates per-model buckets returned by unified `retrieveUserQuotaSummary`
/// responses into the standard Gemini and Claude/GPT quota bars.
pub fn parse_unified_model_buckets(body: &Value) -> (Vec<QuotaBar>, Option<String>, String) {
    let mut gemini = FamilyQuotaAggregate::default();
    let mut claude = FamilyQuotaAggregate::default();

    for group in body["groups"].as_array().into_iter().flatten() {
        for bucket in group["buckets"].as_array().into_iter().flatten() {
            let name = bucket["displayName"]
                .as_str()
                .or_else(|| bucket["bucketId"].as_str())
                .unwrap_or("");
            let Some(key) = family_from_model_name(name) else {
                continue;
            };
            let has_frac = bucket["remainingFraction"].as_f64().is_some();
            let reset_iso = bucket["resetTime"].as_str();
            if !has_frac && reset_iso.is_none() {
                continue;
            }
            let frac = bucket["remainingFraction"]
                .as_f64()
                .unwrap_or(0.0)
                .clamp(0.0, 1.0);
            let pct = (frac * 100.0).round() as u8;
            if key == "agGemini5h" {
                gemini.observe(pct, reset_iso);
            } else {
                claude.observe(pct, reset_iso);
            }
        }
    }

    finish_family_aggregate(gemini, claude)
}

/// Aggregates `fetchAvailableModels` `quotaInfo` entries into the standard
/// Gemini and Claude/GPT quota bars when `retrieveUserQuotaSummary` has no windows.
pub fn parse_available_models_quota(body: &Value) -> (Vec<QuotaBar>, Option<String>, String) {
    let mut gemini = FamilyQuotaAggregate::default();
    let mut claude = FamilyQuotaAggregate::default();

    for (model_id, info) in body["models"].as_object().into_iter().flatten() {
        if info["disabled"].as_bool() == Some(true) {
            continue;
        }
        let label = info["displayName"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(model_id);
        let Some(key) = family_from_model_name(label).or_else(|| family_from_model_name(model_id))
        else {
            continue;
        };
        let quota_info = &info["quotaInfo"];
        let has_frac = quota_info["remainingFraction"].as_f64().is_some();
        let reset_iso = quota_info["resetTime"].as_str();
        if !has_frac && reset_iso.is_none() {
            continue;
        }
        let frac = quota_info["remainingFraction"]
            .as_f64()
            .unwrap_or(0.0)
            .clamp(0.0, 1.0);
        let pct = (frac * 100.0).round() as u8;
        if key == "agGemini5h" {
            gemini.observe(pct, reset_iso);
        } else {
            claude.observe(pct, reset_iso);
        }
    }

    finish_family_aggregate(gemini, claude)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partial_quota_keeps_primary_and_adds_only_explicit_windows() {
        let bar = |key: &str, pct| QuotaBar {
            label_key: key.into(),
            remaining_pct: pct,
            reset_time_iso: None,
        };
        let mut bars = vec![bar("agGemini5h", 100), bar("agClaude5h", 100)];
        assert!(needs_weekly(&bars));
        merge_windows(
            &mut bars,
            vec![bar("agGemini5h", 12), bar("agGeminiWeekly", 100)],
        );
        assert_eq!(bars.len(), 3);
        assert_eq!(bars[0].remaining_pct, 100);
        assert!(needs_weekly(&bars));
        merge_windows(&mut bars, vec![bar("agClaudeWeekly", 0)]);
        assert!(!needs_weekly(&bars));
        assert_eq!(bars[3].remaining_pct, 0);
    }

    #[test]
    fn legacy_quota_grant_requires_the_same_known_account() {
        let current = serde_json::json!({"unified": true, "id_token_email": "name@example.com"});
        let same = serde_json::json!({"id_token_email": "Name@example.com"});
        let different = serde_json::json!({"id_token_email": "other@example.com"});
        assert!(can_use_legacy_quota(&current, &same));
        assert!(!can_use_legacy_quota(&current, &different));
        assert!(!can_use_legacy_quota(&current, &current));
        assert!(!can_use_legacy_quota(&Value::Null, &Value::Null));
    }

    #[test]
    fn reads_quota_project_from_metadata() {
        for value in [serde_json::json!("demo"), serde_json::json!({"id":"demo"})] {
            assert_eq!(
                project_id(&serde_json::json!({"cloudaicompanionProject":value})),
                Some("demo")
            );
        }
        assert_eq!(
            project_id(&serde_json::json!({"cloudaicompanionProject":" "})),
            None
        );
    }

    #[test]
    fn unified_model_buckets_do_not_create_quota_windows() {
        let (bars, reset, _) = parse_cloudcode_quota(&serde_json::json!({
            "groups": [{"displayName": "All Models", "buckets": [
                {"bucketId": "neon", "displayName": "Gemini Neon", "remainingFraction": 0.75},
                {"bucketId": "carbon", "displayName": "Gemini Carbon"},
                {"bucketId": "opus", "displayName": "Claude Opus", "remainingFraction": 0.6},
                {"bucketId": "gpt", "displayName": "GPT", "remainingFraction": 0.4},
                {"bucketId": "other", "displayName": "Other", "remainingFraction": 0.1}
            ]}]
        }));
        assert!(bars.is_empty());
        assert!(reset.is_none());
    }

    #[test]
    fn only_confirmed_tiers_set_the_plan() {
        assert_eq!(
            parse_plan(
                &serde_json::json!({"paidTier":{"id":"standard-tier","name":"Google AI Pro"}})
            )
            .as_deref(),
            Some("AI Pro")
        );
        assert_eq!(
            parse_plan(&serde_json::json!({"currentTier":"ai-ultra-tier"})).as_deref(),
            Some("AI Ultra")
        );
        assert_eq!(
            parse_plan(&serde_json::json!({"paidTier":{"name":"Product preview"}})),
            None
        );
        assert_eq!(
            parse_plan(&serde_json::json!({"allowedTiers":[{"id":"standard-tier"}]})),
            Some(String::new())
        );
        assert_eq!(
            parse_plan(&serde_json::json!({"paidTier":{"id":"ai-plus-tier"}})).as_deref(),
            Some("AI Plus")
        );
    }

    #[test]
    fn round_trips_keyring_value_and_parses_cloudcode_quota() {
        let bundle = serde_json::json!({
            "token": { "access_token": "ya29.abc", "refresh_token": "1//xyz" },
            "auth_method": "consumer"
        });
        let encoded = encode_keyring_value(&bundle).unwrap();
        let decoded = decode_keyring_value(&encoded).unwrap();
        assert_eq!(decoded["token"]["access_token"], "ya29.abc");

        let quota_json = serde_json::json!({
            "groups": [
                {
                    "displayName": "Gemini Models",
                    "buckets": [
                        { "window": "weekly", "remainingFraction": 0.00827215, "resetTime": "2026-12-15T05:00:00Z" },
                        { "window": "5h", "remainingFraction": 0.55549395, "resetTime": "2026-12-12T05:00:00Z" }
                    ]
                },
                {
                    "displayName": "Claude and GPT models",
                    "buckets": [
                        { "window": "weekly", "remainingFraction": 0.5 },
                        { "window": "5h" }
                    ]
                }
            ]
        });
        let (bars, iso, _) = parse_cloudcode_quota(&quota_json);
        assert_eq!(bars.len(), 4);
        assert_eq!(bars[0].label_key, "agGemini5h");
        assert_eq!(bars[0].remaining_pct, 56);
        assert_eq!(bars[1].label_key, "agGeminiWeekly");
        assert_eq!(bars[1].remaining_pct, 1);
        assert_eq!(
            bars[1].reset_time_iso.as_deref(),
            Some("2026-12-15T05:00:00Z")
        );
        assert_eq!(bars[2].label_key, "agClaude5h");
        assert_eq!(bars[2].remaining_pct, 0);
        assert!(bars[2].reset_time_iso.is_none());
        assert_eq!(bars[3].remaining_pct, 50);
        assert_eq!(iso.as_deref(), Some("2026-12-12T05:00:00Z"));
    }

    #[test]
    fn uses_weekly_reset_when_only_weekly_quota_is_reported() {
        let reset = "2026-12-19T12:30:00Z";
        let quota = serde_json::json!({
            "groups": [{
                "displayName": "Gemini Models",
                "buckets": [{ "window": "weekly", "remainingFraction": 0.32, "resetTime": reset }]
            }]
        });

        let (bars, iso, label) = parse_cloudcode_quota(&quota);
        assert_eq!(bars.len(), 1);
        assert_eq!(bars[0].label_key, "agGeminiWeekly");
        assert_eq!(bars[0].remaining_pct, 32);
        assert_eq!(bars[0].reset_time_iso.as_deref(), Some(reset));
        assert_eq!(iso.as_deref(), Some(reset));
        assert!(!label.is_empty());
    }

    #[test]
    fn skips_invalid_short_window_reset() {
        let reset = "2026-12-19T12:30:00Z";
        let quota = serde_json::json!({
            "groups": [{
                "displayName": "Gemini Models",
                "buckets": [
                    { "window": "5h", "resetTime": "unavailable" },
                    { "window": "weekly", "resetTime": reset }
                ]
            }]
        });

        let (bars, iso, label) = parse_cloudcode_quota(&quota);
        assert!(bars[0].reset_time_iso.is_none());
        assert_eq!(iso.as_deref(), Some(reset));
        assert!(!label.is_empty());
    }

    #[test]
    fn unified_model_buckets_fallback_aggregates_by_family_minimum() {
        let body = serde_json::json!({
            "groups": [{
                "displayName": "All Models",
                "buckets": [
                    {"bucketId": "neon", "displayName": "Gemini Neon", "remainingFraction": 0.75, "resetTime": "2026-12-16T08:00:00Z"},
                    {"bucketId": "carbon", "displayName": "Gemini Carbon", "remainingFraction": 0.4, "resetTime": "2026-12-16T06:00:00Z"},
                    {"bucketId": "opus", "displayName": "Claude Opus", "remainingFraction": 0.6},
                    {"bucketId": "gpt", "displayName": "GPT", "remainingFraction": 0.25, "resetTime": "2026-12-16T07:00:00Z"},
                    {"bucketId": "other", "displayName": "Other", "remainingFraction": 0.1}
                ]
            }]
        });
        let (bars, iso, label) = parse_unified_model_buckets(&body);
        assert_eq!(bars.len(), 2);
        assert_eq!(bars[0].label_key, "agGemini5h");
        assert_eq!(bars[0].remaining_pct, 40);
        assert_eq!(
            bars[0].reset_time_iso.as_deref(),
            Some("2026-12-16T06:00:00Z")
        );
        assert_eq!(bars[1].label_key, "agClaude5h");
        assert_eq!(bars[1].remaining_pct, 25);
        assert_eq!(iso.as_deref(), Some("2026-12-16T06:00:00Z"));
        assert!(!label.is_empty());
    }

    #[test]
    fn available_models_fallback_aggregates_active_families() {
        let body = serde_json::json!({
            "models": {
                "gemini-3.5-pro": {
                    "displayName": "Gemini Pro",
                    "quotaInfo": { "remainingFraction": 0.85, "resetTime": "2026-12-16T09:00:00Z" }
                },
                "gemini-disabled": {
                    "disabled": true,
                    "quotaInfo": { "remainingFraction": 0.0 }
                },
                "claude-sonnet": {
                    "displayName": "Claude Sonnet",
                    "quotaInfo": { "resetTime": "2026-12-16T05:00:00Z" }
                },
                "model-without-quota": {
                    "displayName": "Gemini Experimental"
                }
            }
        });
        let (bars, iso, _) = parse_available_models_quota(&body);
        assert_eq!(bars.len(), 2);
        assert_eq!(bars[0].label_key, "agGemini5h");
        assert_eq!(bars[0].remaining_pct, 85);
        assert_eq!(bars[1].label_key, "agClaude5h");
        assert_eq!(bars[1].remaining_pct, 0);
        assert_eq!(iso.as_deref(), Some("2026-12-16T05:00:00Z"));
    }

    #[test]
    fn parses_windowed_bucket_ids_and_skips_retired_argon_buckets() {
        let body = serde_json::json!({
            "groups": [
                {
                    "displayName": "All Models",
                    "buckets": [
                        { "bucketId": "gemini-weekly", "remainingFraction": 0.42, "resetTime": "2026-12-23T00:00:00Z" },
                        { "bucketId": "gemini-5h", "remainingFraction": 0.90, "resetTime": "2026-12-16T18:00:00Z" },
                        { "bucketId": "gemini-argon-wtu-weekly", "remainingFraction": 0.05 },
                        { "bucketId": "3p-weekly", "remainingFraction": 0.77, "resetTime": "2026-12-24T00:00:00Z" },
                        { "bucketId": "3p-5h", "remainingFraction": 1.0 }
                    ]
                }
            ]
        });
        let (bars, iso, _) = parse_cloudcode_quota(&body);
        assert_eq!(bars.len(), 4);
        assert_eq!(bars[0].label_key, "agGemini5h");
        assert_eq!(bars[0].remaining_pct, 90);
        assert_eq!(bars[1].label_key, "agGeminiWeekly");
        assert_eq!(bars[1].remaining_pct, 42);
        assert_eq!(bars[2].label_key, "agClaude5h");
        assert_eq!(bars[2].remaining_pct, 100);
        assert_eq!(bars[3].label_key, "agClaudeWeekly");
        assert_eq!(bars[3].remaining_pct, 77);
        assert_eq!(iso.as_deref(), Some("2026-12-16T18:00:00Z"));
    }
}
