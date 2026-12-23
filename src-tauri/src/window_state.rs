use serde::{Deserialize, Serialize};
use std::{path::PathBuf, sync::Mutex, time::Duration};
use tauri::{LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent};

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq)]
struct Placement {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
}

impl Placement {
    fn capture(window: &WebviewWindow, previous: Option<Self>) -> Option<Self> {
        if window.is_minimized().ok()? || window.is_fullscreen().ok()? {
            return None;
        }
        if window.is_maximized().ok()? {
            return previous.map(|p| Self {
                maximized: true,
                ..p
            });
        }
        let pos = window.outer_position().ok()?;
        let size = window.inner_size().ok()?;
        (size.width > 0 && size.height > 0).then_some(Self {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
            maximized: false,
        })
    }

    fn restore(self, window: &WebviewWindow) {
        let Ok(monitors) = window.available_monitors() else {
            return;
        };
        let target = monitors.iter().find(|monitor| {
            let area = monitor.work_area();
            let dx = i64::from(self.x) - i64::from(area.position.x);
            let dy = i64::from(self.y) - i64::from(area.position.y);
            dx >= -16
                && dy >= -16
                && dx + 96 < i64::from(area.size.width)
                && dy + 40 < i64::from(area.size.height)
        });
        let fallback = window.primary_monitor().ok().flatten();
        let Some(monitor) = target.or(fallback.as_ref()) else {
            return;
        };
        let area = monitor.work_area();
        if target.is_some() {
            let _ = window.set_position(PhysicalPosition::new(self.x, self.y));
        }
        let _ = window.set_size(PhysicalSize::new(
            self.width.min(area.size.width),
            self.height.min(area.size.height.saturating_sub(40).max(1)),
        ));
        if target.is_none() {
            let _ = window.center();
        }
        if self.maximized {
            let _ = window.maximize();
        }
    }
}

struct State {
    path: PathBuf,
    placement: Option<Placement>,
    pending: Option<tauri::async_runtime::JoinHandle<()>>,
}

impl State {
    fn save(&self) {
        if let Some(p) = self.placement
            && let Ok(bytes) = serde_json::to_vec(&p)
            && let Err(err) = crate::vault::atomic_write(&self.path, &bytes)
        {
            log::warn!("Cannot save window placement: {err}");
        }
    }
}

pub fn attach(window: WebviewWindow) {
    let _ = window.set_min_size(Some(LogicalSize::new(360.0, 360.0)));
    let Ok(dir) = window.app_handle().path().app_config_dir() else {
        return;
    };
    let path = dir.join("main-window.json");
    let saved = std::fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Placement>(&bytes).ok())
        .filter(|p| p.width > 0 && p.height > 0);
    if let Some(p) = saved {
        p.restore(&window);
    }
    let placement = saved.or_else(|| Placement::capture(&window, None));
    window.app_handle().manage(Mutex::new(State {
        path,
        placement,
        pending: None,
    }));
    let main = window.clone();
    window.on_window_event(move |event| {
        if !matches!(
            event,
            WindowEvent::Moved(_) | WindowEvent::Resized(_) | WindowEvent::CloseRequested { .. }
        ) {
            return;
        }
        let app = main.app_handle();
        let state = app.state::<Mutex<State>>();
        let previous = state.lock().unwrap().placement;
        let Some(next) = Placement::capture(&main, previous) else {
            return;
        };
        let mut state = state.lock().unwrap();
        if let Some(task) = state.pending.take() {
            task.abort();
        }
        state.placement = Some(next);
        if matches!(event, WindowEvent::CloseRequested { .. }) {
            state.save();
        } else {
            let app = app.clone();
            state.pending = Some(tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(350)).await;
                flush(&app);
            }));
        }
    });
}

pub fn flush(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<Mutex<State>>() {
        state.lock().unwrap().save();
    }
}
