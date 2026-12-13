import { openUrl } from "@tauri-apps/plugin-opener";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { configureAntigravityOAuth } from "../services/tauriApi";

interface Props {
  fieldPrefix: string;
  onBack: () => void;
  onConfigured: () => void;
}

export function AntigravityOAuthSetup({
  fieldPrefix,
  onBack,
  onConfigured,
}: Props) {
  const { t } = useTranslation();
  const [file, setFile] = useState<File | null>(null);
  const [scopes, setScopes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (!file || saving) return;
    setSaving(true);
    setError(null);
    try {
      await configureAntigravityOAuth(await file.text(), scopes.trim());
      onConfigured();
    } catch (problem) {
      setError(String(problem));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      className="oauth-setup"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="modal-subtitle">{t("antigravitySetupInstructions")}</div>
      <div className="field">
        <label htmlFor={`${fieldPrefix}-credentials`}>
          {t("antigravityCredentialsFile")}
        </label>
        <input
          id={`${fieldPrefix}-credentials`}
          type="file"
          accept=".json,application/json"
          required
          disabled={saving}
          onChange={(event) => {
            setError(null);
            setFile(event.currentTarget.files?.[0] ?? null);
          }}
        />
      </div>
      <div className="field">
        <label htmlFor={`${fieldPrefix}-scopes`}>
          {t("antigravityQuotaScopes")}
        </label>
        <input
          id={`${fieldPrefix}-scopes`}
          value={scopes}
          spellCheck={false}
          disabled={saving}
          aria-describedby={`${fieldPrefix}-scope-note`}
          onChange={(event) => setScopes(event.currentTarget.value)}
        />
        <p id={`${fieldPrefix}-scope-note`} className="auth-hint">
          {t("antigravityQuotaScopesHint")}
        </p>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="modal-actions">
        <button
          className="btn-secondary"
          type="button"
          disabled={saving}
          onClick={() => {
            void openUrl("https://console.cloud.google.com/auth/clients").catch(
              (problem) => setError(String(problem)),
            );
          }}
        >
          {t("antigravityOpenGoogleConsole")}
        </button>
        <button
          className="btn-secondary"
          type="button"
          disabled={saving}
          onClick={onBack}
        >
          {t("antigravitySetupBack")}
        </button>
        <button
          className="btn-primary"
          type="submit"
          disabled={saving || !file}
        >
          {t("antigravitySaveAndSignIn")}
        </button>
      </div>
    </form>
  );
}
