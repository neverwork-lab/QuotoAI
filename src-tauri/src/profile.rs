//! Dev vs release profile isolation (data dir, keyring, deep link).

/// `true` for `tauri dev` / debug builds; `false` for release packages.
pub fn is_dev_profile() -> bool {
    cfg!(debug_assertions)
}

/// Home-relative vault folder. Dev keeps accounts separate from production.
pub fn vault_dir_name() -> &'static str {
    if is_dev_profile() {
        ".quotoai-dev"
    } else {
        ".quotoai"
    }
}

/// OS keyring service name for the vault master key.
pub fn keyring_service() -> &'static str {
    if is_dev_profile() {
        "com.quotoai.app.dev"
    } else {
        "com.quotoai.app"
    }
}

/// Deep-link scheme registered by this build (`quotoai` / `quotoai-dev`).
pub fn deep_link_scheme() -> &'static str {
    if is_dev_profile() {
        "quotoai-dev"
    } else {
        "quotoai"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profile_names_are_non_empty() {
        assert!(!vault_dir_name().is_empty());
        assert!(!keyring_service().is_empty());
        assert!(!deep_link_scheme().is_empty());
        assert_ne!(vault_dir_name(), "");
        assert!(deep_link_scheme().starts_with("quotoai"));
    }
}
