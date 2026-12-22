//! Local SQLite history of quota remaining-% snapshots for trend charts.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use crate::domain::QuotaBar;
use crate::error::Result;

const DB_FILE: &str = "quota_history.sqlite";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaSnapshotPoint {
    pub label_key: String,
    pub remaining_pct: u8,
    pub reset_time_iso: Option<String>,
    pub recorded_at: i64,
}

pub struct QuotaHistory {
    path: PathBuf,
}

impl QuotaHistory {
    pub fn open_in(vault_dir: &Path) -> Result<Self> {
        let path = vault_dir.join(DB_FILE);
        let history = Self { path };
        history.with_conn(|conn| {
            conn.execute_batch(
                "CREATE TABLE IF NOT EXISTS quota_snapshots (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    account_id TEXT NOT NULL,
                    label_key TEXT NOT NULL,
                    remaining_pct INTEGER NOT NULL,
                    reset_time_iso TEXT,
                    recorded_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_quota_account_time
                    ON quota_snapshots(account_id, recorded_at);
                CREATE INDEX IF NOT EXISTS idx_quota_account_label_time
                    ON quota_snapshots(account_id, label_key, recorded_at);",
            )?;
            Ok(())
        })?;
        Ok(history)
    }

    fn with_conn<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let conn = Connection::open(&self.path)?;
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;")?;
        f(&conn)
    }

    pub fn append_account_bars(&self, account_id: &str, bars: &[QuotaBar]) -> Result<()> {
        if bars.is_empty() {
            return Ok(());
        }
        let recorded_at = now_ms();
        self.with_conn(|conn| {
            let tx = conn.unchecked_transaction()?;
            {
                let mut stmt = tx.prepare(
                    "INSERT INTO quota_snapshots
                        (account_id, label_key, remaining_pct, reset_time_iso, recorded_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                )?;
                for bar in bars {
                    stmt.execute(params![
                        account_id,
                        bar.label_key,
                        bar.remaining_pct as i64,
                        bar.reset_time_iso,
                        recorded_at,
                    ])?;
                }
            }
            tx.commit()?;
            Ok(())
        })
    }

    pub fn list_account_since(
        &self,
        account_id: &str,
        since_ms: i64,
    ) -> Result<Vec<QuotaSnapshotPoint>> {
        self.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT label_key, remaining_pct, reset_time_iso, recorded_at
                 FROM quota_snapshots
                 WHERE account_id = ?1 AND recorded_at >= ?2
                 ORDER BY recorded_at ASC, id ASC",
            )?;
            let rows = stmt.query_map(params![account_id, since_ms], |row| {
                Ok(QuotaSnapshotPoint {
                    label_key: row.get(0)?,
                    remaining_pct: row.get::<_, i64>(1)? as u8,
                    reset_time_iso: row.get(2)?,
                    recorded_at: row.get(3)?,
                })
            })?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            Ok(out)
        })
    }

    pub fn clear_account(&self, account_id: &str) -> Result<u64> {
        self.with_conn(|conn| {
            let changed = conn.execute(
                "DELETE FROM quota_snapshots WHERE account_id = ?1",
                params![account_id],
            )?;
            Ok(changed as u64)
        })
    }

    pub fn clear_all(&self) -> Result<u64> {
        self.with_conn(|conn| {
            let changed = conn.execute("DELETE FROM quota_snapshots", [])?;
            Ok(changed as u64)
        })
    }

    pub fn count_all(&self) -> Result<u64> {
        self.with_conn(|conn| {
            let count: i64 = conn
                .query_row("SELECT COUNT(*) FROM quota_snapshots", [], |row| row.get(0))
                .optional()?
                .unwrap_or(0);
            Ok(count as u64)
        })
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::QuotaBar;
    use tempfile::tempdir;

    #[test]
    fn appends_lists_and_clears_per_account() {
        let dir = tempdir().unwrap();
        let history = QuotaHistory::open_in(dir.path()).unwrap();
        history
            .append_account_bars(
                "acc-1",
                &[
                    QuotaBar {
                        label_key: "window5h".into(),
                        remaining_pct: 80,
                        reset_time_iso: Some("2026-01-01T00:00:00Z".into()),
                    },
                    QuotaBar {
                        label_key: "windowWeekly".into(),
                        remaining_pct: 50,
                        reset_time_iso: None,
                    },
                ],
            )
            .unwrap();
        history
            .append_account_bars(
                "acc-2",
                &[QuotaBar {
                    label_key: "window5h".into(),
                    remaining_pct: 10,
                    reset_time_iso: None,
                }],
            )
            .unwrap();

        let points = history.list_account_since("acc-1", 0).unwrap();
        assert_eq!(points.len(), 2);
        assert_eq!(points[0].label_key, "window5h");
        assert_eq!(points[0].remaining_pct, 80);

        assert_eq!(history.clear_account("acc-1").unwrap(), 2);
        assert!(history.list_account_since("acc-1", 0).unwrap().is_empty());
        assert_eq!(history.count_all().unwrap(), 1);
        assert_eq!(history.clear_all().unwrap(), 1);
        assert_eq!(history.count_all().unwrap(), 0);
    }
}
