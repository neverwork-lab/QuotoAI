use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::domain::AccountRecord;
use crate::error::{AppError, Result};

const KEYRING_SERVICE: &str = "com.quotoai.app";
const KEYRING_USER: &str = "vault-master-key-v1";
const NONCE_LEN: usize = 12;

#[derive(Debug, Default, Serialize, Deserialize)]
struct RegistryFile {
    #[serde(default)]
    accounts: Vec<AccountRecord>,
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

impl Vault {
    /// Opens or initializes the vault in `~/.quotoai`.
    pub fn open_default() -> Result<Self> {
        let home = dirs::home_dir()
            .ok_or_else(|| AppError::Invalid("Unable to locate home directory".into()))?;
        let dir = home.join(".quotoai");
        Self::open_at(dir)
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

    pub fn has_registry(&self) -> bool {
        self.registry_path().exists()
    }

    pub fn load_accounts(&self) -> Result<Vec<AccountRecord>> {
        let path = self.registry_path();
        if !path.exists() {
            return Ok(Vec::new());
        }
        let raw = fs::read_to_string(path)?;
        let reg: RegistryFile = serde_json::from_str(&raw)?;
        Ok(reg.accounts)
    }

    pub fn save_accounts(&self, accounts: &[AccountRecord]) -> Result<()> {
        let reg = RegistryFile {
            accounts: accounts.to_vec(),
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
    load_or_create_master_key_for(dir, KEYRING_SERVICE, KEYRING_USER)
}

fn load_or_create_master_key_for(dir: &Path, service: &str, user: &str) -> Result<[u8; 32]> {
    // Prefer OS credential store when available; fall back to local keyfile on headless environments.
    if let Ok(entry) = keyring::Entry::new(service, user) {
        if let Ok(encoded) = entry.get_password() {
            if let Ok(bytes) = STANDARD.decode(encoded.trim()) {
                if bytes.len() == 32 {
                    let mut key = [0u8; 32];
                    key.copy_from_slice(&bytes);
                    return Ok(key);
                }
            }
        }
        let mut key = [0u8; 32];
        getrandom::fill(&mut key).map_err(|e| AppError::Crypto(format!("RNG failure: {e}")))?;
        let encoded = STANDARD.encode(key);
        if entry.set_password(&encoded).is_ok()
            && entry.get_password().is_ok_and(|stored| stored.trim() == encoded)
        {
            return Ok(key);
        }
    }

    let fallback_path = dir.join(".vault.key");
    if fallback_path.exists() {
        let encoded = fs::read_to_string(&fallback_path)?;
        let bytes = STANDARD
            .decode(encoded.trim())
            .map_err(|e| AppError::Crypto(e.to_string()))?;
        if bytes.len() == 32 {
            let mut key = [0u8; 32];
            key.copy_from_slice(&bytes);
            return Ok(key);
        }
    }

    let mut key = [0u8; 32];
    getrandom::fill(&mut key).map_err(|e| AppError::Crypto(format!("RNG failure: {e}")))?;
    atomic_write(&fallback_path, STANDARD.encode(key).as_bytes())?;
    Ok(key)
}

pub fn atomic_write(target: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = target.with_extension("tmp");
    fs::write(&tmp, bytes)?;
    fs::rename(&tmp, target)?;
    Ok(())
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
    fn master_key_persists_across_reopen() {
        let dir = tempdir().unwrap();
        let test_user = format!("test-master-key-{}", uuid::Uuid::new_v4());

        let key1 = load_or_create_master_key_for(dir.path(), KEYRING_SERVICE, &test_user).unwrap();
        let vault1 = Vault {
            dir: dir.path().to_path_buf(),
            master_key: key1,
        };
        let secret = serde_json::json!({ "access_token": "persist_check_token" });
        vault1.set_secret("acc-1", secret.clone()).unwrap();

        let key2 = load_or_create_master_key_for(dir.path(), KEYRING_SERVICE, &test_user).unwrap();
        assert_eq!(key1, key2, "Master key must remain identical across restarts");

        let vault2 = Vault {
            dir: dir.path().to_path_buf(),
            master_key: key2,
        };
        let loaded = vault2.get_secret("acc-1").unwrap().unwrap();
        assert_eq!(loaded, secret);

        // Clean up temporary OS keyring entry
        if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, &test_user) {
            let _ = entry.delete_credential();
        }
    }
}
