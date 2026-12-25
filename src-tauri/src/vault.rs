//! Local account metadata and encrypted credential storage.

use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::domain::AccountRecord;
use crate::error::{AppError, Result};

const KEYRING_USER: &str = "vault-master-key-v1";
const NONCE_LEN: usize = 12;

#[derive(Debug, Default, Serialize, Deserialize)]
struct RegistryFile {
    #[serde(default)]
    accounts: Vec<AccountRecord>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    ignored_local_ids: Vec<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct SecretMap {
    #[serde(default)]
    secrets: HashMap<String, Value>,
}

/// Manages account metadata (`accounts.json`) and AES-256-GCM encrypted credentials (`vault.enc`).
pub struct Vault {
    dir: PathBuf,
    master_key: [u8; 32],
}

/// Preferences are independent of credential/network operations.
pub struct PreferencesStore {
    path: PathBuf,
}

impl PreferencesStore {
    pub fn load(&self) -> Result<Option<Value>> {
        if !self.path.exists() {
            return Ok(None);
        }
        let raw = fs::read_to_string(&self.path)?;
        Ok(Some(serde_json::from_str(&raw)?))
    }

    pub fn save(&self, preferences: &Value) -> Result<()> {
        let raw = serde_json::to_string_pretty(preferences)?;
        atomic_write(&self.path, raw.as_bytes())
    }
}

impl Vault {
    #[cfg(test)]
    pub(crate) fn test_vault(dir: PathBuf) -> Self {
        Self {
            dir,
            master_key: [7; 32],
        }
    }

    /// Opens or initializes the shared vault (`~/.quotoai`).
    pub fn open_default() -> Result<Self> {
        let home = dirs::home_dir()
            .ok_or_else(|| AppError::Invalid("Unable to locate home directory".into()))?;
        let dir = home.join(crate::profile::vault_dir_name());
        // Only the release profile migrates the legacy `~/.quoto` install.
        if !crate::profile::is_dev_profile() {
            let previous = home.join(".quoto");
            if !dir.try_exists()? && previous.try_exists()? {
                return Self::migrate_previous(&previous, dir);
            }
        }
        let vault = Self::open_at(dir)?;
        let legacy_dev = home.join(".quotoai-dev");
        if let Err(err) = vault.merge_legacy_dev_if_needed(&legacy_dev) {
            log::warn!("failed to merge legacy .quotoai-dev profile: {err}");
        }
        Ok(vault)
    }

    fn merge_legacy_dev_if_needed(&self, legacy_dev: &Path) -> Result<()> {
        let marker = self.dir.join(".merged-dev");
        if marker.try_exists()? || !legacy_dev.try_exists()? {
            return Ok(());
        }
        let dev_key =
            load_or_create_master_key_for(legacy_dev, "com.quotoai.app.dev", KEYRING_USER)?;
        let source = Self {
            dir: legacy_dev.to_owned(),
            master_key: dev_key,
        };
        let dev_accounts = source.load_accounts()?;
        if dev_accounts.is_empty() {
            let _ = fs::write(&marker, b"merged\n");
            return Ok(());
        }
        let dev_secrets = source.load_secret_map()?;
        let mut accounts = self.load_accounts()?;
        let mut secrets = self.load_secret_map()?;
        let mut changed = false;

        for dev_acc in dev_accounts {
            let dev_email = dev_acc.email.trim();
            let existing_idx = accounts.iter().position(|acc| {
                acc.id == dev_acc.id
                    || (acc.provider == dev_acc.provider
                        && !dev_email.is_empty()
                        && acc.email.trim().eq_ignore_ascii_case(dev_email))
            });
            match existing_idx {
                Some(idx) => {
                    let existing_id = accounts[idx].id.clone();
                    if accounts[idx].auth_expired && !dev_acc.auth_expired {
                        if existing_id != dev_acc.id {
                            secrets.secrets.remove(&existing_id);
                        }
                        if let Some(secret) = dev_secrets.secrets.get(&dev_acc.id) {
                            secrets.secrets.insert(dev_acc.id.clone(), secret.clone());
                        }
                        accounts[idx] = dev_acc;
                        changed = true;
                    } else if !secrets.secrets.contains_key(&existing_id)
                        && let Some(secret) = dev_secrets.secrets.get(&dev_acc.id)
                    {
                        secrets.secrets.insert(existing_id, secret.clone());
                        changed = true;
                    }
                }
                None => {
                    if let Some(secret) = dev_secrets.secrets.get(&dev_acc.id) {
                        secrets.secrets.insert(dev_acc.id.clone(), secret.clone());
                    }
                    accounts.push(dev_acc);
                    changed = true;
                }
            }
        }

        if changed {
            self.save_secret_map(&secrets)?;
            self.save_accounts(&accounts)?;
        }
        fs::write(&marker, b"merged\n")?;
        Ok(())
    }

    fn migrate_previous(previous: &Path, dir: PathBuf) -> Result<Self> {
        let master_key = load_or_create_master_key_for(previous, "com.quoto.app", KEYRING_USER)?;
        let source = Self {
            dir: previous.to_owned(),
            master_key,
        };
        let staged = tempfile::tempdir_in(dir.parent().expect("vault has a parent"))?;
        let destination = Self {
            dir: staged.path().to_owned(),
            master_key,
        };

        if source.registry_path().try_exists()? {
            fs::copy(source.registry_path(), destination.registry_path())?;
        }
        if source.vault_path().try_exists()? {
            let mut map = source.load_secret_map()?;
            for object in map.secrets.values_mut().filter_map(Value::as_object_mut) {
                for (old, new) in [
                    ("quoto_google_client_id", "quotoai_google_client_id"),
                    ("quoto_google_client_secret", "quotoai_google_client_secret"),
                ] {
                    if let Some(value) = object.remove(old) {
                        object.entry(new).or_insert(value);
                    }
                }
            }
            destination.save_secret_map(&map)?;
        }

        store_master_key(
            staged.path(),
            crate::profile::keyring_service(),
            KEYRING_USER,
            master_key,
        )?;
        fs::rename(staged.path(), &dir)?;
        Ok(Self { dir, master_key })
    }

    /// Opens or initializes the vault at an explicit directory (used in tests and portable setups).
    pub fn open_at(dir: PathBuf) -> Result<Self> {
        fs::create_dir_all(&dir)?;
        let master_key = load_or_create_master_key(&dir)?;
        Ok(Self { dir, master_key })
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn registry_path(&self) -> PathBuf {
        self.dir.join("accounts.json")
    }

    fn vault_path(&self) -> PathBuf {
        self.dir.join("vault.enc")
    }

    pub fn preferences_store(&self) -> PreferencesStore {
        PreferencesStore {
            path: self.dir.join("preferences.json"),
        }
    }

    pub fn load_preferences(&self) -> Result<Option<Value>> {
        self.preferences_store().load()
    }

    #[cfg(test)]
    pub fn save_preferences(&self, preferences: &Value) -> Result<()> {
        self.preferences_store().save(preferences)
    }

    /// Distinguishes a new installation from an existing empty registry.
    pub fn has_registry(&self) -> bool {
        self.registry_path().exists()
    }

    pub fn load_accounts(&self) -> Result<Vec<AccountRecord>> {
        let path = self.registry_path();
        if !path.exists() {
            return Ok(Vec::new());
        }
        let raw = fs::read_to_string(path)?;
        let mut reg: RegistryFile = serde_json::from_str(&raw)?;
        // Older registries record authentication failures only as error text.
        for account in &mut reg.accounts {
            if account.provider == crate::domain::ProviderKind::Antigravity {
                crate::providers::antigravity::normalize_cached_quota(&mut account.bars);
            }
            if account.stale && !account.auth_expired {
                let legacy_error =
                    AppError::AuthExpired(account.provider.as_str().into()).to_string();
                account.auth_expired = account.last_error.as_deref() == Some(legacy_error.as_str());
            }
        }
        Ok(reg.accounts)
    }

    pub fn save_accounts(&self, accounts: &[AccountRecord]) -> Result<()> {
        self.save_registry(accounts, None)
    }

    pub fn ignored_local_ids(&self) -> Result<Vec<String>> {
        let path = self.registry_path();
        if !path.try_exists()? {
            return Ok(Vec::new());
        }
        Ok(serde_json::from_slice::<RegistryFile>(&fs::read(path)?)?.ignored_local_ids)
    }

    pub fn save_registry(&self, accounts: &[AccountRecord], removed: Option<&str>) -> Result<()> {
        let mut ignored_local_ids = self.ignored_local_ids()?;
        if let Some(id) = removed {
            ignored_local_ids.push(id.to_owned());
        }
        ignored_local_ids.retain(|id| !accounts.iter().any(|a| &a.id == id));
        let reg = RegistryFile {
            accounts: accounts.to_vec(),
            ignored_local_ids,
        };
        let raw = serde_json::to_string_pretty(&reg)?;
        atomic_write(&self.registry_path(), raw.as_bytes())
    }

    pub fn get_secret(&self, account_id: &str) -> Result<Option<Value>> {
        let map = self.load_secret_map()?;
        Ok(map.secrets.get(account_id).cloned())
    }

    pub fn set_secret(&self, account_id: &str, secret: Value) -> Result<()> {
        let mut map = self.load_secret_map()?;
        map.secrets.insert(account_id.to_owned(), secret);
        self.save_secret_map(&map)
    }

    pub fn delete_secret(&self, account_id: &str) -> Result<()> {
        let mut map = self.load_secret_map()?;
        map.secrets.remove(account_id);
        self.save_secret_map(&map)
    }

    fn load_secret_map(&self) -> Result<SecretMap> {
        let path = self.vault_path();
        if !path.exists() {
            return Ok(SecretMap::default());
        }
        let bytes = fs::read(path)?;
        if bytes.len() <= NONCE_LEN {
            return Err(AppError::Crypto("Corrupted vault.enc payload".into()));
        }
        // The file stores the nonce followed by the authenticated ciphertext.
        let (nonce_bytes, ciphertext) = bytes.split_at(NONCE_LEN);
        let cipher = Aes256Gcm::new_from_slice(&self.master_key)
            .map_err(|e| AppError::Crypto(e.to_string()))?;
        let nonce = Nonce::from_slice(nonce_bytes);
        let plaintext = cipher
            .decrypt(nonce, ciphertext)
            .map_err(|_| AppError::Crypto("Failed to decrypt vault.enc".into()))?;
        Ok(serde_json::from_slice(&plaintext)?)
    }

    fn save_secret_map(&self, map: &SecretMap) -> Result<()> {
        let plaintext = serde_json::to_vec(map)?;
        // Generate a fresh nonce for each write under the same master key.
        let mut nonce_bytes = [0u8; NONCE_LEN];
        getrandom::fill(&mut nonce_bytes)
            .map_err(|e| AppError::Crypto(format!("RNG failure: {e}")))?;

        let cipher = Aes256Gcm::new_from_slice(&self.master_key)
            .map_err(|e| AppError::Crypto(e.to_string()))?;
        let nonce = Nonce::from_slice(&nonce_bytes);
        let ciphertext = cipher
            .encrypt(nonce, plaintext.as_ref())
            .map_err(|e| AppError::Crypto(e.to_string()))?;

        let mut out = Vec::with_capacity(NONCE_LEN + ciphertext.len());
        out.extend_from_slice(&nonce_bytes);
        out.extend_from_slice(&ciphertext);
        atomic_write(&self.vault_path(), &out)
    }
}

fn load_or_create_master_key(dir: &Path) -> Result<[u8; 32]> {
    load_or_create_master_key_for(dir, crate::profile::keyring_service(), KEYRING_USER)
}

fn load_or_create_master_key_for(dir: &Path, service: &str, user: &str) -> Result<[u8; 32]> {
    let key_path = dir.join(".vault.key");
    let entry = keyring::Entry::new(service, user);
    let system_key = entry.as_ref().ok().and_then(|entry| {
        entry
            .get_password()
            .ok()
            .and_then(|encoded| decode_key(&encoded))
    });
    let file_key = fs::read_to_string(&key_path)
        .ok()
        .and_then(|encoded| decode_key(&encoded));

    // An existing vault determines its key by successful decryption. A restored
    // keyring or unreadable fallback file must not cause a new key to be created.
    if dir.join("vault.enc").exists() {
        for key in [system_key, file_key].into_iter().flatten() {
            let candidate = Vault {
                dir: dir.to_owned(),
                master_key: key,
            };
            if candidate.load_secret_map().is_ok() {
                return Ok(key);
            }
        }
        return Err(AppError::Crypto(
            "No available key can decrypt the existing vault".into(),
        ));
    }

    if let Some(key) = system_key.or(file_key) {
        return Ok(key);
    }
    if key_path.exists() {
        return Err(AppError::Crypto(
            "Unable to read the existing vault key file".into(),
        ));
    }

    let mut key = [0u8; 32];
    getrandom::fill(&mut key).map_err(|e| AppError::Crypto(format!("RNG failure: {e}")))?;
    store_master_key(dir, service, user, key)?;
    Ok(key)
}

fn store_master_key(dir: &Path, service: &str, user: &str, key: [u8; 32]) -> Result<()> {
    let encoded = STANDARD.encode(key);
    if let Ok(entry) = keyring::Entry::new(service, user) {
        let stored = entry.get_password();
        if stored.as_ref().is_ok_and(|stored| stored.trim() == encoded)
            || (matches!(stored, Err(keyring::Error::NoEntry))
                && entry.set_password(&encoded).is_ok()
                && entry
                    .get_password()
                    .is_ok_and(|stored| stored.trim() == encoded))
        {
            return Ok(());
        }
    }
    atomic_write(&dir.join(".vault.key"), encoded.as_bytes())?;
    Ok(())
}

fn decode_key(encoded: &str) -> Option<[u8; 32]> {
    STANDARD.decode(encoded.trim()).ok()?.try_into().ok()
}

/// Writes and flushes a temporary file beside the destination before replacing it.
/// Callers coordinate updates that span multiple files.
pub fn atomic_write(target: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = target.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&tmp)?;
    let write = file.write_all(bytes).and_then(|()| file.sync_all());
    drop(file);
    let result = write.and_then(|()| fs::rename(&tmp, target));
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    Ok(result?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn round_trip_vault_encryption_and_secret_crud() {
        let dir = tempdir().unwrap();
        // Force deterministic fallback keyfile in test temp dir
        let key = [7u8; 32];
        let vault = Vault {
            dir: dir.path().to_path_buf(),
            master_key: key,
        };

        let secret = serde_json::json!({
            "access_token": "tok_secret_123",
            "refresh_token": "ref_secret_456"
        });
        vault.set_secret("codex-1", secret.clone()).unwrap();

        let raw_disk = fs::read(dir.path().join("vault.enc")).unwrap();
        let disk_str = String::from_utf8_lossy(&raw_disk);
        assert!(!disk_str.contains("tok_secret_123"));

        let loaded = vault.get_secret("codex-1").unwrap().unwrap();
        assert_eq!(loaded, secret);

        vault.delete_secret("codex-1").unwrap();
        assert!(vault.get_secret("codex-1").unwrap().is_none());
    }

    #[test]
    fn existing_vault_uses_the_key_that_decrypts_it() {
        let dir = tempdir().unwrap();
        let user = format!("test-fallback-key-{}", uuid::Uuid::new_v4());
        let vault = Vault {
            dir: dir.path().into(),
            master_key: [7; 32],
        };
        vault
            .set_secret("fixture", serde_json::json!({"value": "fixture"}))
            .unwrap();
        let key_path = dir.path().join(".vault.key");
        fs::write(&key_path, STANDARD.encode([7; 32])).unwrap();
        let service = crate::profile::keyring_service();
        assert_eq!(
            load_or_create_master_key_for(dir.path(), service, &user).unwrap(),
            [7; 32]
        );

        fs::write(&key_path, STANDARD.encode([8; 32])).unwrap();
        let before = fs::read(vault.vault_path()).unwrap();
        assert!(load_or_create_master_key_for(dir.path(), service, &user).is_err());
        assert_eq!(fs::read(vault.vault_path()).unwrap(), before);
        assert_eq!(
            fs::read_to_string(key_path).unwrap(),
            STANDARD.encode([8; 32])
        );
    }

    #[test]
    fn master_key_persists_across_reopen() {
        let dir = tempdir().unwrap();
        let test_user = format!("test-master-key-{}", uuid::Uuid::new_v4());
        let service = crate::profile::keyring_service();

        let key1 = load_or_create_master_key_for(dir.path(), service, &test_user).unwrap();
        let vault1 = Vault {
            dir: dir.path().to_path_buf(),
            master_key: key1,
        };
        let secret = serde_json::json!({ "access_token": "persist_check_token" });
        vault1.set_secret("acc-1", secret.clone()).unwrap();

        let key2 = load_or_create_master_key_for(dir.path(), service, &test_user).unwrap();
        assert_eq!(
            key1, key2,
            "Master key must remain identical across restarts"
        );

        let vault2 = Vault {
            dir: dir.path().to_path_buf(),
            master_key: key2,
        };
        let loaded = vault2.get_secret("acc-1").unwrap().unwrap();
        assert_eq!(loaded, secret);

        // Clean up temporary OS keyring entry
        if let Ok(entry) = keyring::Entry::new(service, &test_user) {
            let _ = entry.delete_credential();
        }
    }

    #[tokio::test]
    async fn preferences_save_while_account_store_locked() {
        let dir = tempdir().unwrap();
        let vault = Vault::test_vault(dir.path().to_path_buf());
        let preferences = tokio::sync::Mutex::new(vault.preferences_store());
        let accounts = tokio::sync::Mutex::new(vault);
        let busy_refresh = accounts.lock().await;
        let expected = serde_json::json!({"cardAppearance": {"actions": ["edit"]}});
        tokio::time::timeout(std::time::Duration::from_secs(1), async {
            let store = preferences.lock().await;
            store.save(&expected).unwrap();
            assert_eq!(store.load().unwrap(), Some(expected.clone()));
        })
        .await
        .expect("preferences must not wait for the account refresh lock");
        assert_eq!(busy_refresh.load_preferences().unwrap(), Some(expected));
    }

    #[test]
    fn preferences_round_trip_on_disk() {
        let dir = tempdir().unwrap();
        let vault = Vault {
            dir: dir.path().to_path_buf(),
            master_key: [7u8; 32],
        };
        assert_eq!(vault.load_preferences().unwrap(), None);
        let prefs = serde_json::json!({
            "cardAppearance": { "quotaStyle": { "codex": { "progress": "ring" } } },
            "dismissedUpdateVersion": "1.0.1"
        });
        vault.save_preferences(&prefs).unwrap();
        assert_eq!(vault.load_preferences().unwrap(), Some(prefs));
    }
}
