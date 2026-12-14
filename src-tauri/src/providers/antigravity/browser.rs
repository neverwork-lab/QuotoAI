//! Google desktop OAuth sessions owned by QuotoAI.

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use url::Url;

use crate::domain::AccountRecord;
use crate::error::{AppError, Result};
use crate::vault::Vault;

const AUTHORIZE_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const USERINFO_URL: &str = "https://openidconnect.googleapis.com/v1/userinfo";
const CLIENT_CONFIG_KEY: &str = "settings:antigravity-google-oauth";

/// Public Cloud Code / Antigravity desktop OAuth client (installed-app; not a user secret).
/// Same identifiers used by Antigravity and other quota tools; overridable via env.
const PUBLIC_CLIENT_ID: &str =
    "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com";
const PUBLIC_CLIENT_SECRET: &str = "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";
const PUBLIC_QUOTA_SCOPES: &str = concat!(
    "https://www.googleapis.com/auth/cloud-platform ",
    "https://www.googleapis.com/auth/userinfo.email ",
    "https://www.googleapis.com/auth/userinfo.profile ",
    "https://www.googleapis.com/auth/cclog ",
    "https://www.googleapis.com/auth/experimentsandconfigs",
);

#[derive(Deserialize, Serialize)]
pub(crate) struct DesktopClient {
    id: String,
    secret: String,
    quota_scopes: String,
}

impl DesktopClient {
    pub(crate) fn public_desktop() -> Self {
        Self {
            id: PUBLIC_CLIENT_ID.into(),
            secret: PUBLIC_CLIENT_SECRET.into(),
            quota_scopes: PUBLIC_QUOTA_SCOPES.into(),
        }
    }

    pub(crate) fn from_environment() -> Option<Self> {
        let id = std::env::var("QUOTOAI_GOOGLE_OAUTH_CLIENT_ID").ok()?;
        let secret = std::env::var("QUOTOAI_GOOGLE_OAUTH_CLIENT_SECRET").ok()?;
        if id.trim().is_empty() || secret.trim().is_empty() {
            return None;
        }
        Some(Self {
            id,
            secret,
            quota_scopes: std::env::var("QUOTOAI_GOOGLE_ANTIGRAVITY_SCOPES")
                .unwrap_or_else(|_| PUBLIC_QUOTA_SCOPES.into()),
        })
    }

    pub(crate) fn configured(vault: &Vault) -> Result<Option<Self>> {
        match vault.get_secret(CLIENT_CONFIG_KEY)? {
            Some(value) => Ok(Some(serde_json::from_value(value)?)),
            None => Ok(Some(
                Self::from_environment().unwrap_or_else(Self::public_desktop),
            )),
        }
    }

    fn resolve_for_client_id(client_id: &str) -> Option<Self> {
        Self::from_environment()
            .filter(|client| client.id == client_id)
            .or_else(|| {
                let public = Self::public_desktop();
                (public.id == client_id).then_some(public)
            })
    }

    pub(crate) fn authorize_url(
        &self,
        redirect: &str,
        state: &str,
        challenge: &str,
    ) -> Result<String> {
        let mut url = Url::parse(AUTHORIZE_URL).map_err(|err| AppError::OAuth(err.to_string()))?;
        let scopes = format!("openid email {}", self.quota_scopes);
        url.query_pairs_mut().extend_pairs([
            ("client_id", self.id.as_str()),
            ("redirect_uri", redirect),
            ("response_type", "code"),
            ("scope", scopes.trim()),
            ("state", state),
            ("code_challenge", challenge),
            ("code_challenge_method", "S256"),
            ("access_type", "offline"),
            ("prompt", "select_account consent"),
        ]);
        Ok(url.into())
    }

    pub(crate) async fn exchange_code(
        &self,
        http: &reqwest::Client,
        code: &str,
        redirect: &str,
        verifier: &str,
    ) -> Result<(AccountRecord, Value)> {
        let token = self
            .request_token(
                http,
                &[
                    ("grant_type", "authorization_code"),
                    ("code", code),
                    ("redirect_uri", redirect),
                    ("code_verifier", verifier),
                ],
            )
            .await?;
        let identity: GoogleIdentity = http
            .get(USERINFO_URL)
            .bearer_auth(&token.access_token)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;

        if !identity.email_verified || !identity.email.contains('@') {
            return Err(AppError::OAuth(
                "Google did not verify the account email".into(),
            ));
        }
        let refresh_token = token.refresh_token.as_deref().ok_or_else(|| {
            AppError::OAuth("Google did not issue an offline refresh token".into())
        })?;
        let bundle = json!({
            "id_token_email": identity.email.to_ascii_lowercase(),
            "quotoai_google_client_id": self.id,
            "quotoai_google_client_secret": self.secret,
            "token": token.bundle(refresh_token),
        });
        let (mut account, secret) = super::account_from_bundle(&bundle, false)?;
        account.bars.clear();
        Ok((account, secret))
    }

    async fn request_token(
        &self,
        http: &reqwest::Client,
        grant_fields: &[(&str, &str)],
    ) -> Result<GoogleToken> {
        let mut fields = vec![
            ("client_id", self.id.as_str()),
            ("client_secret", self.secret.as_str()),
        ];
        fields.extend_from_slice(grant_fields);
        let response = http.post(TOKEN_URL).form(&fields).send().await?;
        if !response.status().is_success() {
            let status = response.status().as_u16();
            let error = response.json::<GoogleTokenError>().await.ok();
            if error.is_some_and(|body| body.error == "invalid_grant") {
                return Err(AppError::AuthExpired("Google Antigravity".into()));
            }
            return Err(AppError::ProviderHttp {
                endpoint: "Google OAuth token".into(),
                status,
            });
        }
        Ok(response.json().await?)
    }
}

#[derive(Deserialize)]
struct GoogleIdentity {
    email: String,
    email_verified: bool,
}

#[derive(Deserialize)]
struct GoogleToken {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: u32,
}

impl GoogleToken {
    fn bundle(&self, refresh_token: &str) -> Value {
        json!({
            "access_token": self.access_token,
            "refresh_token": refresh_token,
            "expires_at": Utc::now().timestamp() + i64::from(self.expires_in),
        })
    }
}

#[derive(Deserialize)]
struct GoogleTokenError {
    error: String,
}

pub(crate) fn is_browser_session(secret: &Value) -> bool {
    secret["quotoai_google_client_id"].is_string()
}

pub(super) async fn refresh_if_needed(
    http: &reqwest::Client,
    saved: &Value,
) -> Result<Option<Value>> {
    let Some(client_id) = saved["quotoai_google_client_id"].as_str() else {
        return Ok(None);
    };
    if saved["token"]["expires_at"]
        .as_i64()
        .is_some_and(|expiry| expiry > Utc::now().timestamp() + 60)
    {
        return Ok(None);
    }
    let client = saved["quotoai_google_client_secret"]
        .as_str()
        .map(|secret| DesktopClient {
            id: client_id.into(),
            secret: secret.into(),
            quota_scopes: String::new(),
        })
        .or_else(|| DesktopClient::resolve_for_client_id(client_id))
        .ok_or_else(|| AppError::AuthExpired("Google Antigravity".into()))?;
    let refresh_token = saved["token"]["refresh_token"]
        .as_str()
        .ok_or_else(|| AppError::AuthExpired("Google Antigravity".into()))?;
    let token = client
        .request_token(
            http,
            &[
                ("grant_type", "refresh_token"),
                ("refresh_token", refresh_token),
            ],
        )
        .await?;
    let mut updated = saved.clone();
    updated["token"] = token.bundle(token.refresh_token.as_deref().unwrap_or(refresh_token));
    Ok(Some(updated))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn authorization_url_uses_account_selection_and_loopback_pkce() {
        let client = DesktopClient {
            id: "test-client".into(),
            secret: "test-secret".into(),
            quota_scopes: "test-quota-scope".into(),
        };
        let redirect = "http://127.0.0.1:12345/auth/callback";
        let url = Url::parse(
            &client
                .authorize_url(redirect, "state", "challenge")
                .unwrap(),
        )
        .unwrap();
        let params: HashMap<_, _> = url.query_pairs().collect();

        assert_eq!(url.host_str(), Some("accounts.google.com"));
        assert_eq!(params["redirect_uri"], redirect);
        assert_eq!(params["state"], "state");
        assert_eq!(params["code_challenge"], "challenge");
        assert_eq!(params["code_challenge_method"], "S256");
        assert_eq!(params["scope"], "openid email test-quota-scope");
        assert_eq!(params["prompt"], "select_account consent");
        assert!(!url.as_str().contains("test-secret"));
    }

    #[test]
    fn public_desktop_client_is_available_without_env() {
        let client = DesktopClient::public_desktop();
        assert_eq!(client.id, PUBLIC_CLIENT_ID);
        assert!(!client.secret.is_empty());
        assert!(
            client
                .quota_scopes
                .contains("https://www.googleapis.com/auth/cloud-platform")
        );
    }

    #[test]
    fn resolve_for_client_id_falls_back_to_public_desktop() {
        let resolved = DesktopClient::resolve_for_client_id(PUBLIC_CLIENT_ID).unwrap();
        assert_eq!(resolved.id, PUBLIC_CLIENT_ID);
        assert!(DesktopClient::resolve_for_client_id("unknown-client").is_none());
    }

    #[test]
    fn public_authorize_url_includes_cloud_code_scopes() {
        let client = DesktopClient::public_desktop();
        let url = Url::parse(
            &client
                .authorize_url(
                    &format!(
                        "http://localhost:{}/oauth-callback",
                        crate::oauth::ANTIGRAVITY_OAUTH_PORT
                    ),
                    "state",
                    "challenge",
                )
                .unwrap(),
        )
        .unwrap();
        let params: HashMap<_, _> = url.query_pairs().collect();
        assert_eq!(
            params["redirect_uri"],
            format!(
                "http://localhost:{}/oauth-callback",
                crate::oauth::ANTIGRAVITY_OAUTH_PORT
            )
        );
        assert!(params["scope"].contains("cloud-platform"));
        assert!(params["scope"].contains("openid"));
    }
}
