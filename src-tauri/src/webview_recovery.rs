//! Recover from WebView2 process deaths that leave a blank window after sleep
//! or long background time. wry/Tauri do not subscribe to `ProcessFailed` by
//! default, so a dead browser process otherwise stays as an empty frame.

#![cfg(windows)]

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, Runtime, WebviewWindow};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE, ICoreWebView2,
    ICoreWebView2ProcessFailedEventArgs,
};
use webview2_com::ProcessFailedEventHandler;

static RESTARTING: AtomicBool = AtomicBool::new(false);

/// How long to wait for the page health probe before forcing a reload.
const PROBE_TIMEOUT: Duration = Duration::from_millis(1600);

/// Attach a WebView2 `ProcessFailed` handler that reloads or restarts QuotoAI.
pub fn attach<R: Runtime>(window: &WebviewWindow<R>) {
    let app = window.app_handle().clone();
    let label = window.label().to_string();

    if let Err(error) = window.with_webview(move |platform| {
        let controller = platform.controller();
        let core = match unsafe { controller.CoreWebView2() } {
            Ok(core) => core,
            Err(error) => {
                log::warn!("webview recovery: CoreWebView2 unavailable ({error})");
                return;
            }
        };

        let handler_app = app.clone();
        let handler_label = label.clone();
        let handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
            let kind = process_failed_kind(args.as_ref());
            on_process_failed(&handler_app, &handler_label, kind, sender);
            Ok(())
        }));

        let mut token = 0_i64;
        if let Err(error) = unsafe { core.add_ProcessFailed(&handler, &mut token) } {
            log::warn!("webview recovery: failed to hook ProcessFailed ({error})");
        } else {
            log::info!("webview recovery: ProcessFailed hooked for {label}");
        }
    }) {
        log::warn!("webview recovery: with_webview failed ({error})");
    }
}

/// Probe the page on focus / show. Reloads when the UI is blank or the webview
/// no longer answers (common after sleep). Checks are free; only reloads are
/// rate-limited.
pub fn probe_and_recover_if_blank<R: Runtime>(window: &WebviewWindow<R>, guard: &BlankReloadGuard) {
    let answered = Arc::new(AtomicBool::new(false));
    let window_for_cb = window.clone();
    let guard_flag = guard.clone_flag();
    let answered_cb = Arc::clone(&answered);

    let probe = r#"(function () {
  try {
    var ready = document.documentElement.dataset.quotoaiReady === '1';
    if (!ready) return 'booting';
    var root = document.getElementById('root');
    if (!root || root.childElementCount === 0) return 'empty-root';
    if (!root.querySelector('.app-shell, .tray-popover-window')) return 'no-shell';
    if (root.getBoundingClientRect().height < 8) return 'zero-height';
    return 'ok';
  } catch (e) {
    return 'error';
  }
})()"#;

    let launched = window.eval_with_callback(probe, move |raw| {
        answered_cb.store(true, Ordering::SeqCst);
        let status = normalize_probe_result(&raw);
        if status == "ok" || status == "booting" {
            return;
        }
        log::warn!("webview recovery: blank UI on focus ({status}); reloading");
        if guard_flag.allow_reload() {
            let _ = window_for_cb.reload();
        }
    });

    if launched.is_err() {
        log::warn!("webview recovery: health probe failed to start; reloading");
        if guard.allow_reload() {
            let _ = window.reload();
        }
        return;
    }

    // Frozen webview: eval never returns → force reload after a short wait.
    let window_timeout = window.clone();
    let guard_timeout = guard.clone_flag();
    let answered_timeout = Arc::clone(&answered);
    std::thread::spawn(move || {
        std::thread::sleep(PROBE_TIMEOUT);
        if answered_timeout.load(Ordering::SeqCst) {
            return;
        }
        log::warn!("webview recovery: health probe timed out; reloading");
        if guard_timeout.allow_reload() {
            let _ = window_timeout.reload();
        }
    });
}

fn normalize_probe_result(raw: &str) -> &str {
    let trimmed = raw.trim().trim_matches('"');
    if trimmed.is_empty() { "empty" } else { trimmed }
}

fn process_failed_kind(args: Option<&ICoreWebView2ProcessFailedEventArgs>) -> i32 {
    let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND(-1);
    if let Some(args) = args {
        if unsafe { args.ProcessFailedKind(&mut kind) }.is_err() {
            return -1;
        }
    }
    kind.0
}

fn on_process_failed<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    kind: i32,
    sender: Option<ICoreWebView2>,
) {
    let name = kind_name(kind);
    log::warn!("webview recovery: {label} process failed: {name} ({kind})");

    match kind {
        k if k == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED.0 => {
            restart_app(app, label);
        }
        k if k == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED.0
            || k == COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED.0
            || k == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE.0 =>
        {
            if let Some(core) = sender {
                if unsafe { core.Reload() }.is_err() {
                    log::warn!("webview recovery: Reload failed for {label}; restarting");
                    restart_app(app, label);
                }
            } else if let Some(window) = app.get_webview_window(label) {
                let _ = window.reload();
            }
        }
        _ => {
            // GPU / utility exits are normally recovered by WebView2 itself.
        }
    }
}

fn restart_app<R: Runtime>(app: &AppHandle<R>, label: &str) {
    if RESTARTING.swap(true, Ordering::SeqCst) {
        return;
    }
    log::warn!("webview recovery: restarting QuotoAI after browser exit ({label})");
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(50));
        app.request_restart();
    });
}

fn kind_name(kind: i32) -> &'static str {
    match kind {
        0 => "BROWSER_PROCESS_EXITED",
        1 => "RENDER_PROCESS_EXITED",
        2 => "RENDER_PROCESS_UNRESPONSIVE",
        3 => "FRAME_RENDER_PROCESS_EXITED",
        4 => "UTILITY_PROCESS_EXITED",
        5 => "SANDBOX_HELPER_PROCESS_EXITED",
        6 => "GPU_PROCESS_EXITED",
        7 => "PPAPI_PLUGIN_PROCESS_EXITED",
        8 => "PPAPI_BROKER_PROCESS_EXITED",
        9 => "UNKNOWN_PROCESS_EXITED",
        _ => "UNRECOGNIZED",
    }
}

/// Rate-limit actual reloads so focus spam cannot loop. Probes stay free.
#[derive(Clone)]
pub struct BlankReloadGuard {
    last_reload: Arc<std::sync::Mutex<Option<Instant>>>,
}

impl Default for BlankReloadGuard {
    fn default() -> Self {
        Self {
            last_reload: Arc::new(std::sync::Mutex::new(None)),
        }
    }
}

impl BlankReloadGuard {
    pub fn clone_flag(&self) -> Self {
        self.clone()
    }

    pub fn allow_reload(&self) -> bool {
        let mut guard = self
            .last_reload
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let now = Instant::now();
        if guard.is_some_and(|at| now.duration_since(at) < Duration::from_secs(8)) {
            return false;
        }
        *guard = Some(now);
        true
    }
}
