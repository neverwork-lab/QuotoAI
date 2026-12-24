//! Antigravity `state.vscdb` unified state sync and minimal protobuf encoding.

use std::path::{Path, PathBuf};

use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::{Connection, OptionalExtension};
use serde_json::Value;

use crate::error::{AppError, Result};

fn invalid(message: &str) -> AppError {
    AppError::Invalid(message.into())
}

fn state_db_path() -> Option<PathBuf> {
    dirs::config_dir().map(|dir| {
        dir.join("Antigravity")
            .join("User")
            .join("globalStorage")
            .join("state.vscdb")
    })
}

pub(super) fn sync_state_db(grant: &Value) -> Result<()> {
    let Some(db_path) = state_db_path() else {
        return Ok(());
    };
    if !db_path.try_exists()? {
        return Ok(());
    }
    sync_state_db_at(&db_path, grant)
}

pub(super) fn sync_state_db_at(db_path: &Path, grant: &Value) -> Result<()> {
    let access_token = grant["token"]["access_token"]
        .as_str()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| invalid("Antigravity session is missing access_token"))?;
    let refresh_token = grant["token"]["refresh_token"]
        .as_str()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| invalid("Antigravity session is missing refresh_token"))?;
    let expiry = grant["token"]["expires_at"]
        .as_i64()
        .or_else(|| {
            grant["token"]["expiry"]
                .as_str()
                .and_then(|iso| chrono::DateTime::parse_from_rfc3339(iso).ok())
                .map(|time| time.timestamp())
        })
        .unwrap_or(0);
    let id_token = grant["id_token"].as_str().filter(|value| !value.is_empty());
    let email = super::account_from_bundle(grant, false)
        .ok()
        .map(|(account, _)| account.email)
        .filter(|value| !value.eq_ignore_ascii_case("antigravity@gmail.com"));

    let mut db = Connection::open_with_flags(db_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(|error| invalid(&format!("Cannot open Antigravity state.vscdb: {error}")))?;

    let conn = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|error| invalid(&format!("Cannot lock Antigravity state: {error}")))?;
    let current_topic = conn
        .query_row(
            "SELECT value FROM ItemTable WHERE key = ?",
            ["antigravityUnifiedStateSync.oauthToken"],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| invalid(&format!("Cannot read Antigravity state.vscdb: {error}")))?
        .and_then(|raw| STANDARD.decode(raw).ok())
        .unwrap_or_default();

    let mut topic = pb_remove_topic_entry(&current_topic, "oauthTokenInfoSentinelKey");
    let oauth_info = pb_oauth_info(access_token, refresh_token, expiry, id_token);
    topic.extend(pb_topic_entry("oauthTokenInfoSentinelKey", &oauth_info));
    let topic_b64 = STANDARD.encode(&topic);

    conn.execute(
        "INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?, ?)",
        ["antigravityUnifiedStateSync.oauthToken", &topic_b64],
    )
    .map_err(|error| invalid(&format!("Cannot update Antigravity oauthToken: {error}")))?;

    if let Some(email) = email.as_deref() {
        let user_payload = [pb_string_field(3, email), pb_string_field(7, email)].concat();
        let user_topic = pb_topic_entry("userStatusSentinelKey", &user_payload);
        let user_topic_b64 = STANDARD.encode(user_topic);
        conn.execute(
            "INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?, ?)",
            ["antigravityUnifiedStateSync.userStatus", &user_topic_b64],
        )
        .map_err(|error| invalid(&format!("Cannot update Antigravity userStatus: {error}")))?;
    }

    conn.execute(
        "INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?, ?)",
        ["antigravityOnboarding", "true"],
    )
    .map_err(|error| invalid(&format!("Cannot update Antigravity onboarding: {error}")))?;

    conn.commit()
        .map_err(|error| invalid(&format!("Cannot commit Antigravity state: {error}")))
}

fn pb_varint(mut value: u64) -> Vec<u8> {
    let mut buf = Vec::new();
    while value >= 0x80 {
        buf.push((value & 0x7F | 0x80) as u8);
        value >>= 7;
    }
    buf.push(value as u8);
    buf
}

fn pb_len_delim(field_num: u32, data: &[u8]) -> Vec<u8> {
    let mut out = pb_varint(((field_num as u64) << 3) | 2);
    out.extend(pb_varint(data.len() as u64));
    out.extend_from_slice(data);
    out
}

fn pb_string_field(field_num: u32, value: &str) -> Vec<u8> {
    pb_len_delim(field_num, value.as_bytes())
}

fn pb_varint_field(field_num: u32, value: u64) -> Vec<u8> {
    let mut out = pb_varint((field_num as u64) << 3);
    out.extend(pb_varint(value));
    out
}

fn pb_oauth_info(
    access_token: &str,
    refresh_token: &str,
    expiry: i64,
    id_token: Option<&str>,
) -> Vec<u8> {
    let mut timestamp = pb_varint_field(1, expiry as u64);
    timestamp.extend(pb_varint_field(2, 0));

    let mut out = Vec::new();
    out.extend(pb_string_field(1, access_token));
    out.extend(pb_string_field(2, "Bearer"));
    out.extend(pb_string_field(3, refresh_token));
    out.extend(pb_len_delim(4, &timestamp));
    if let Some(id_token) = id_token {
        out.extend(pb_string_field(5, id_token));
    }
    out
}

fn pb_topic_entry(sentinel_key: &str, payload: &[u8]) -> Vec<u8> {
    let row = pb_string_field(1, &STANDARD.encode(payload));
    let entry = [pb_string_field(1, sentinel_key), pb_len_delim(2, &row)].concat();
    pb_len_delim(1, &entry)
}

fn pb_read_varint(data: &[u8], mut pos: usize) -> Option<(u64, usize)> {
    let mut result = 0u64;
    let mut shift = 0u32;
    loop {
        let byte = *data.get(pos)?;
        result |= ((byte & 0x7F) as u64) << shift;
        pos += 1;
        if byte & 0x80 == 0 {
            return Some((result, pos));
        }
        shift += 7;
        if shift >= 64 {
            return None;
        }
    }
}

fn pb_skip_field(data: &[u8], pos: usize, wire_type: u8) -> Option<usize> {
    match wire_type {
        0 => pb_read_varint(data, pos).map(|(_, next)| next),
        1 => pos.checked_add(8).filter(|&next| next <= data.len()),
        2 => {
            let (len, content) = pb_read_varint(data, pos)?;
            content
                .checked_add(len as usize)
                .filter(|&next| next <= data.len())
        }
        5 => pos.checked_add(4).filter(|&next| next <= data.len()),
        _ => None,
    }
}

fn pb_entry_key(entry: &[u8]) -> Option<&str> {
    let mut offset = 0;
    while offset < entry.len() {
        let (tag, after_tag) = pb_read_varint(entry, offset)?;
        let wire_type = (tag & 7) as u8;
        let field_num = (tag >> 3) as u32;
        if field_num == 1 && wire_type == 2 {
            let (len, content) = pb_read_varint(entry, after_tag)?;
            let end = content.checked_add(len as usize)?;
            return std::str::from_utf8(entry.get(content..end)?).ok();
        }
        offset = pb_skip_field(entry, after_tag, wire_type)?;
    }
    None
}

fn pb_remove_topic_entry(data: &[u8], target_key: &str) -> Vec<u8> {
    let mut out = Vec::new();
    let mut offset = 0;
    while offset < data.len() {
        let Some((tag, after_tag)) = pb_read_varint(data, offset) else {
            return Vec::new();
        };
        let wire_type = (tag & 7) as u8;
        let field_num = (tag >> 3) as u32;
        let Some(next) = pb_skip_field(data, after_tag, wire_type) else {
            return Vec::new();
        };
        let mut remove = false;
        if field_num == 1
            && wire_type == 2
            && let Some((len, content)) = pb_read_varint(data, after_tag)
            && let Some(end) = content.checked_add(len as usize)
            && let Some(entry) = data.get(content..end)
        {
            remove = pb_entry_key(entry) == Some(target_key);
        }
        if !remove {
            out.extend_from_slice(&data[offset..next]);
        }
        offset = next;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protobuf_varint_roundtrips_small_and_multibyte_values() {
        for value in [0u64, 1, 127, 128, 300, 1_798_761_600, u64::MAX] {
            let encoded = pb_varint(value);
            let (decoded, next) = pb_read_varint(&encoded, 0).unwrap();
            assert_eq!(decoded, value);
            assert_eq!(next, encoded.len());
        }
    }

    #[test]
    fn protobuf_topic_entry_removes_only_matching_sentinel_key() {
        let first = pb_topic_entry("keepKey", b"alpha");
        let second = pb_topic_entry("oauthTokenInfoSentinelKey", b"old-token");
        let combined = [first.as_slice(), second.as_slice()].concat();

        let filtered = pb_remove_topic_entry(&combined, "oauthTokenInfoSentinelKey");
        assert_eq!(filtered, first);
    }
}
