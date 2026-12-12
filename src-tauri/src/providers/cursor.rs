use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension};
use serde_json::Value;

use crate::domain::{AccountRecord, BillingCycle, BillingInfo, CurrencyCode, ProviderKind, QuotaBar};
use crate::error::{AppError, Result};
use crate::providers::SwitchBackup;

const CURSOR_USAGE_URL: &str = "https://www.cursor.com/api/usage";
const KEYS: &[&str] = &[
    "cursorAuth/accessToken",
    "cursorAuth/refreshToken",
    "cursorAuth/cachedEmail",
];

pub fn state_db_path() -> Result<PathBuf> {
    let config = dirs::config_dir()
        .or_else(dirs::data_dir)
        .ok_or_else(|| AppError::Invalid("Unable to resolve config directory".into()))?;
    Ok(config
        .join("Cursor")
        .join("User")
        .join("globalStorage")
        .join("state.vscdb"))
}

pub fn import_local() -> Result<(AccountRecord, Value)> {
    let db_path = state_db_path()?;
    import_from_db(&db_path)
}

pub fn import_from_db(db_path: &Path) -> Result<(AccountRecord, Value)> {
    if !db_path.exists() {
        return Err(AppError::NotFound(format!(
            "Cursor state.vscdb not found at {}",
            db_path.display()
        )));
    }
    let conn = Connection::open(db_path)?;
    let access_token: Option<String> = conn
        .query_row(
            "SELECT value FROM ItemTable WHERE key = 'cursorAuth/accessToken'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    let refresh_token: Option<String> = conn
        .query_row(
            "SELECT value FROM ItemTable WHERE key = 'cursorAuth/refreshToken'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    let email: Option<String> = conn
        .query_row(
            "SELECT value FROM ItemTable WHERE key = 'cursorAuth/cachedEmail'",
            [],
            |r| r.get(0),
        )
        .optional()?;

    let access = access_token
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::Invalid("No active Cursor accessToken in state.vscdb".into()))?;
    let email_str = email.unwrap_or_else(|| "cursor@example.com".into());

    let secret = serde_json::json!({
        "accessToken": access,
        "refreshToken": refresh_token.unwrap_or_default(),
        "email": email_str,
    });

    let id = format!(
        "cursor-{}",
        email_str
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(16)
            .collect::<String>()
    );

    let account = AccountRecord {
        id,
        provider: ProviderKind::Cursor,
        name: email_str.split('@').next().unwrap_or("Cursor").to_owned(),
        email: email_str,
        plan: "Pro".into(),
        billing: BillingInfo {
            currency: CurrencyCode::USD,
            custom_currency_symbol: None,
            amount: 20.0,
            cycle: BillingCycle::Monthly,
            custom_cycle_label: None,
        },
        renewal_date: chrono::Local::now()
            .date_naive()
            .checked_add_days(chrono::Days::new(30))
            .map(|d| d.format("%Y-%m-%d").to_string())
            .unwrap_or_else(|| "2027-01-30".into()),
        is_current: true,
        bars: vec![
            QuotaBar {
                label_key: "fastRequests".into(),
                remaining_pct: 100,
            },
            QuotaBar {
                label_key: "monthlyQuota".into(),
                remaining_pct: 100,
            },
        ],
        reset_time_iso: None,
        reset_time_label: String::new(),
        stale: false,
        last_error: None,
    };

    Ok((account, secret))
}

pub async fn fetch_quota(
    http: &reqwest::Client,
    secret: &Value,
) -> Result<(Vec<QuotaBar>, Option<String>, String, Option<Value>)> {
    let access_token = secret["accessToken"]
        .as_str()
        .ok_or_else(|| AppError::AuthExpired("cursor".into()))?;

    let resp = http
        .get(CURSOR_USAGE_URL)
        .bearer_auth(access_token)
        .send()
        .await?;

    if resp.status().as_u16() == 401 {
        return Err(AppError::AuthExpired("cursor".into()));
    }
    if !resp.status().is_success() {
        return Err(AppError::ProviderHttp {
            endpoint: "cursor/api/usage".into(),
            status: resp.status().as_u16(),
        });
    }

    let body: Value = resp.json().await?;
    let (bars, iso, label) = parse_cursor_usage(&body);
    Ok((bars, iso, label, None))
}

pub fn parse_cursor_usage(body: &Value) -> (Vec<QuotaBar>, Option<String>, String) {
    let gpt4 = &body["gpt-4"];
    let used = gpt4["numRequests"].as_f64().unwrap_or(0.0);
    let max = gpt4["maxRequestUsage"].as_f64().unwrap_or(500.0).max(1.0);
    let rem_fast = (100.0 - (used / max) * 100.0).round().clamp(0.0, 100.0) as u8;

    let reset_iso = body["startOfMonth"].as_str().map(ToOwned::to_owned);
    (
        vec![
            QuotaBar {
                label_key: "fastRequests".into(),
                remaining_pct: rem_fast,
            },
            QuotaBar {
                label_key: "monthlyQuota".into(),
                remaining_pct: rem_fast,
            },
        ],
        reset_iso,
        String::new(),
    )
}

pub fn apply_switch(secret: &Value) -> Result<SwitchBackup> {
    let db_path = state_db_path()?;
    apply_switch_at(&db_path, secret)
}

pub fn apply_switch_at(db_path: &Path, secret: &Value) -> Result<SwitchBackup> {
    if !db_path.exists() {
        return Err(AppError::NotFound(format!(
            "Cursor state.vscdb not found at {}",
            db_path.display()
        )));
    }
    let conn = Connection::open(db_path)?;
    let mut previous_values = Vec::new();
    for &key in KEYS {
        let prev: Option<String> = conn
            .query_row("SELECT value FROM ItemTable WHERE key = ?1", [key], |r| {
                r.get(0)
            })
            .optional()?;
        previous_values.push((key.to_owned(), prev));
    }

    let tx = conn.unchecked_transaction()?;
    let pairs = [
        ("cursorAuth/accessToken", secret["accessToken"].as_str().unwrap_or_default()),
        ("cursorAuth/refreshToken", secret["refreshToken"].as_str().unwrap_or_default()),
        ("cursorAuth/cachedEmail", secret["email"].as_str().unwrap_or_default()),
    ];
    for (k, v) in pairs {
        tx.execute(
            "INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?1, ?2)",
            [k, v],
        )?;
    }
    tx.commit()?;

    Ok(SwitchBackup::CursorSqlite {
        db_path: db_path.to_path_buf(),
        previous_values,
    })
}

pub fn verify_switch(secret: &Value) -> Result<bool> {
    let db_path = state_db_path()?;
    verify_switch_at(&db_path, secret)
}

pub fn verify_switch_at(db_path: &Path, secret: &Value) -> Result<bool> {
    if !db_path.exists() {
        return Ok(false);
    }
    let conn = Connection::open(db_path)?;
    let current: Option<String> = conn
        .query_row(
            "SELECT value FROM ItemTable WHERE key = 'cursorAuth/accessToken'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    Ok(current.as_deref() == secret["accessToken"].as_str())
}

pub fn restore_sqlite_values(db_path: &Path, previous: &[(String, Option<String>)]) -> Result<()> {
    let conn = Connection::open(db_path)?;
    let tx = conn.unchecked_transaction()?;
    for (k, v) in previous {
        match v {
            Some(val) => {
                tx.execute(
                    "INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?1, ?2)",
                    [k.as_str(), val.as_str()],
                )?;
            }
            None => {
                tx.execute("DELETE FROM ItemTable WHERE key = ?1", [k.as_str()])?;
            }
        }
    }
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn sqlite_switch_and_rollback_preserves_previous_account() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("state.vscdb");
        {
            let conn = Connection::open(&db_path).unwrap();
            conn.execute(
                "CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO ItemTable (key, value) VALUES ('cursorAuth/accessToken', 'old_tok')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO ItemTable (key, value) VALUES ('cursorAuth/cachedEmail', 'old@cursor.sh')",
                [],
            )
            .unwrap();
        }

        let next_secret = serde_json::json!({
            "accessToken": "new_tok",
            "refreshToken": "new_ref",
            "email": "new@cursor.sh"
        });
        let backup = apply_switch_at(&db_path, &next_secret).unwrap();
        assert!(verify_switch_at(&db_path, &next_secret).unwrap());

        if let SwitchBackup::CursorSqlite {
            db_path: p,
            previous_values,
        } = backup
        {
            restore_sqlite_values(&p, &previous_values).unwrap();
        }
        let (acc, _) = import_from_db(&db_path).unwrap();
        assert_eq!(acc.email, "old@cursor.sh");
    }
}
