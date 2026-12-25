import { CheckCircle2, Loader2, Radar, Wifi, XCircle, Zap } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  normalizeManualProxyUrl,
  type NetworkProxyConfig,
  type NetworkProxyMode,
} from "../../dashboard/networkProxy";
import * as api from "../../services/tauriApi";

interface Props {
  enabled: boolean;
  proxyDraft: NetworkProxyConfig;
  onChangeProxy: (next: NetworkProxyConfig) => void;
}

export function NetworkProxySettingsGroup({
  enabled,
  proxyDraft,
  onChangeProxy,
}: Props) {
  const { t } = useTranslation();
  const [urlInput, setUrlInput] = useState(proxyDraft.url);
  const [urlError, setUrlError] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [detected, setDetected] = useState<api.DetectedProxyReport | null>(
    null,
  );
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<api.ProxyTestResult | null>(
    null,
  );

  useEffect(() => {
    setUrlInput(proxyDraft.url);
    setUrlError(false);
  }, [proxyDraft.url]);

  const runDetect = useCallback(async () => {
    if (!enabled) return;
    setDetecting(true);
    try {
      const report = await api.detectLocalProxies();
      setDetected(report);
    } catch {
      setDetected(null);
    } finally {
      setDetecting(false);
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    void runDetect();
  }, [enabled, runDetect]);

  const handleModeChange = (mode: NetworkProxyMode) => {
    setTestResult(null);
    setUrlError(false);
    if (mode === "manual") {
      const fallbackUrl =
        normalizeManualProxyUrl(urlInput) ??
        detected?.candidates[0]?.url ??
        proxyDraft.url;
      setUrlInput(fallbackUrl);
      onChangeProxy({ mode: "manual", url: fallbackUrl });
      return;
    }
    onChangeProxy({ mode, url: proxyDraft.url });
  };

  const commitManualUrl = (raw: string) => {
    const normalized = normalizeManualProxyUrl(raw);
    if (!normalized) {
      setUrlError(true);
      return;
    }
    setUrlError(false);
    setUrlInput(normalized);
    setTestResult(null);
    onChangeProxy({ mode: "manual", url: normalized });
  };

  const handleSelectCandidate = (candidateUrl: string) => {
    setUrlInput(candidateUrl);
    setUrlError(false);
    setTestResult(null);
    onChangeProxy({ mode: "manual", url: candidateUrl });
  };

  const handleTest = async () => {
    if (!enabled || testing) return;
    let configToTest = proxyDraft;
    if (proxyDraft.mode === "manual") {
      const normalized = normalizeManualProxyUrl(urlInput);
      if (!normalized) {
        setUrlError(true);
        return;
      }
      setUrlError(false);
      setUrlInput(normalized);
      configToTest = { mode: "manual", url: normalized };
      if (normalized !== proxyDraft.url) {
        onChangeProxy(configToTest);
      }
    }
    setTesting(true);
    setTestResult(null);
    try {
      const result = await api.testNetworkProxy(configToTest);
      setTestResult(result);
    } catch (err) {
      setTestResult({
        ok: false,
        latencyMs: 0,
        effectiveProxy: null,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const normalizedDraft = normalizeManualProxyUrl(urlInput);
  const manualHasUnappliedChange =
    proxyDraft.mode === "manual" &&
    normalizedDraft !== null &&
    normalizedDraft !== proxyDraft.url;

  return (
    <section className="settings-general-group">
      <h2 className="settings-general-heading">
        {t("settingsGeneral.proxySection")}
      </h2>
      <div className="settings-list">
        <div className="settings-row">
          <div className="settings-row-copy">
            <span className="settings-row-title">
              {t("settingsGeneral.proxyMode")}
            </span>
            <span className="settings-row-desc">
              {proxyDraft.mode === "system"
                ? detected?.systemProxy
                  ? t("settingsGeneral.proxySystemDetected", {
                      url: detected.systemProxy,
                    })
                  : t("settingsGeneral.proxySystemNone")
                : proxyDraft.mode === "direct"
                  ? t("settingsGeneral.proxyDirectDesc")
                  : t("settingsGeneral.proxyManualDesc")}
            </span>
          </div>
          <div
            className="settings-segmented"
            role="radiogroup"
            aria-label={t("settingsGeneral.proxyMode")}
          >
            {(["system", "direct", "manual"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={proxyDraft.mode === mode}
                disabled={!enabled}
                className={`settings-segmented-btn${proxyDraft.mode === mode ? " is-active" : ""}`}
                onClick={() => handleModeChange(mode)}
              >
                {t(`settingsGeneral.proxyMode_${mode}`)}
              </button>
            ))}
          </div>
        </div>

        {proxyDraft.mode === "manual" && (
          <div className="settings-proxy-panel">
            <div className="settings-proxy-input-row">
              <input
                type="text"
                className={`settings-proxy-input${urlError ? " is-error" : ""}`}
                value={urlInput}
                disabled={!enabled}
                placeholder="http://127.0.0.1:7897"
                aria-label={t("settingsGeneral.proxyAddress")}
                onChange={(event) => {
                  setUrlInput(event.target.value);
                  setUrlError(false);
                  setTestResult(null);
                }}
                onBlur={() => {
                  if (urlInput.trim()) commitManualUrl(urlInput);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    commitManualUrl(urlInput);
                  }
                }}
              />
              {manualHasUnappliedChange && (
                <button
                  type="button"
                  className="primary-cta settings-action-btn"
                  onClick={() => commitManualUrl(urlInput)}
                >
                  {t("settingsGeneral.proxyApply")}
                </button>
              )}
            </div>
            {urlError && (
              <span className="settings-leave-error" role="alert">
                {t("settingsGeneral.proxyInvalidUrl")}
              </span>
            )}
          </div>
        )}

        <div className="settings-proxy-tools">
          <div className="settings-proxy-tool-actions">
            <button
              type="button"
              className="icon-btn settings-action-btn settings-proxy-btn"
              disabled={!enabled || detecting}
              onClick={() => void runDetect()}
            >
              {detecting ? (
                <Loader2 size={13} className="spin" aria-hidden="true" />
              ) : (
                <Radar size={13} aria-hidden="true" />
              )}
              <span>{t("settingsGeneral.proxyDetect")}</span>
            </button>

            <button
              type="button"
              className="icon-btn settings-action-btn settings-proxy-btn"
              disabled={!enabled || testing}
              onClick={() => void handleTest()}
            >
              {testing ? (
                <Loader2 size={13} className="spin" aria-hidden="true" />
              ) : (
                <Wifi size={13} aria-hidden="true" />
              )}
              <span>{t("settingsGeneral.proxyTest")}</span>
            </button>
          </div>

          {testResult && (
            <div
              className={`settings-proxy-status${testResult.ok ? " is-ok" : " is-fail"}`}
              role="status"
            >
              {testResult.ok ? (
                <>
                  <CheckCircle2 size={14} aria-hidden="true" />
                  <span>
                    {t("settingsGeneral.proxyTestOk", {
                      ms: testResult.latencyMs,
                    })}
                  </span>
                </>
              ) : (
                <>
                  <XCircle size={14} aria-hidden="true" />
                  <span>
                    {t("settingsGeneral.proxyTestFail", {
                      msg: testResult.error ?? "Unknown error",
                    })}
                  </span>
                </>
              )}
            </div>
          )}

          {detected && detected.candidates.length > 0 && (
            <div className="settings-proxy-candidates">
              <span className="settings-proxy-candidates-label">
                <Zap size={12} aria-hidden="true" />
                {t("settingsGeneral.proxyDetectedList")}
              </span>
              <div className="settings-proxy-chips">
                {detected.candidates.map((item) => {
                  const selected =
                    proxyDraft.mode === "manual" && proxyDraft.url === item.url;
                  return (
                    <button
                      key={item.url}
                      type="button"
                      className={`settings-proxy-chip${selected ? " is-active" : ""}`}
                      onClick={() => handleSelectCandidate(item.url)}
                      title={t("settingsGeneral.proxyUseCandidate", {
                        url: item.url,
                      })}
                    >
                      <span className="settings-proxy-chip-name">
                        {item.source === "system"
                          ? t("settingsGeneral.proxySourceSystem")
                          : item.label}
                      </span>
                      <code>{item.url.replace(/^https?:\/\//, "")}</code>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {detected && detected.candidates.length === 0 && !detecting && (
            <span className="settings-row-desc">
              {t("settingsGeneral.proxyNoCandidate")}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
