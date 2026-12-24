//! Tray popover monitor lookup and multi-DPI positioning geometry.

use tauri::{
    AppHandle, LogicalSize, Manager, Monitor, PhysicalPosition, Runtime, Size, WebviewWindow,
};

use super::{TrayAnchor, TrayPopoverState};

#[derive(Clone, Copy, Debug, PartialEq)]
struct PixelRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct PixelSize {
    width: f64,
    height: f64,
}

pub(super) fn position_popover_window<R: Runtime>(
    app: &AppHandle<R>,
    window: &WebviewWindow<R>,
    anchor: TrayAnchor,
) {
    let monitor = find_monitor_for_point(app, anchor.point_x, anchor.point_y);
    let scale = monitor.as_ref().map_or_else(
        || window.scale_factor().unwrap_or(1.0),
        Monitor::scale_factor,
    );
    let (logical_width, logical_height) = app.state::<TrayPopoverState>().logical_size();
    let _ = window.set_size(Size::Logical(LogicalSize::new(
        logical_width,
        logical_height,
    )));
    let popover_size = PixelSize {
        width: (logical_width * scale).round(),
        height: (logical_height * scale).round(),
    };
    let anchor_rect = anchor_to_pixel_rect(anchor, scale);
    let (work_area, monitor_rect) = if let Some(ref mon) = monitor {
        let work = mon.work_area();
        let pos = mon.position();
        let size = mon.size();
        (
            PixelRect {
                x: f64::from(work.position.x),
                y: f64::from(work.position.y),
                width: f64::from(work.size.width),
                height: f64::from(work.size.height),
            },
            PixelRect {
                x: f64::from(pos.x),
                y: f64::from(pos.y),
                width: f64::from(size.width),
                height: f64::from(size.height),
            },
        )
    } else {
        let fallback = PixelRect {
            x: 0.0,
            y: 0.0,
            width: 1920.0 * scale,
            height: 1080.0 * scale,
        };
        (fallback, fallback)
    };
    let pos = compute_popover_position(anchor_rect, popover_size, work_area, monitor_rect, 0.0);
    let _ = window.set_position(tauri::Position::Physical(pos));
}

fn find_monitor_for_point<R: Runtime>(
    app: &AppHandle<R>,
    point_x: f64,
    point_y: f64,
) -> Option<Monitor> {
    if let Ok(monitors) = app.available_monitors() {
        for monitor in monitors {
            let pos = monitor.position();
            let size = monitor.size();
            let left = f64::from(pos.x);
            let top = f64::from(pos.y);
            let right = left + f64::from(size.width);
            let bottom = top + f64::from(size.height);
            if point_x >= left && point_x <= right && point_y >= top && point_y <= bottom {
                return Some(monitor);
            }
        }
    }
    app.primary_monitor().ok().flatten()
}

fn anchor_to_pixel_rect(anchor: TrayAnchor, scale: f64) -> PixelRect {
    if let Some(rect) = anchor.rect {
        let (x, y) = match rect.position {
            tauri::Position::Physical(p) => (f64::from(p.x), f64::from(p.y)),
            tauri::Position::Logical(p) => (p.x * scale, p.y * scale),
        };
        let (width, height) = match rect.size {
            Size::Physical(s) => (f64::from(s.width), f64::from(s.height)),
            Size::Logical(s) => (s.width * scale, s.height * scale),
        };
        if width > 0.0 && height > 0.0 {
            return PixelRect {
                x,
                y,
                width,
                height,
            };
        }
    }
    PixelRect {
        x: anchor.point_x - 12.0 * scale,
        y: anchor.point_y - 12.0 * scale,
        width: 24.0 * scale,
        height: 24.0 * scale,
    }
}

fn compute_popover_position(
    anchor: PixelRect,
    popover: PixelSize,
    work_area: PixelRect,
    monitor: PixelRect,
    margin: f64,
) -> PhysicalPosition<i32> {
    let min_x = work_area.x + margin;
    let max_x = (work_area.x + work_area.width - popover.width - margin).max(min_x);
    let raw_x = anchor.x + (anchor.width / 2.0) - (popover.width / 2.0);
    let clamped_x = raw_x.clamp(min_x, max_x);

    let anchor_center_y = anchor.y + (anchor.height / 2.0);
    let monitor_mid_y = monitor.y + (monitor.height / 2.0);
    let raw_y = if anchor_center_y <= monitor_mid_y {
        // Top taskbar / macOS menu bar: open immediately below the tray icon.
        anchor.y + anchor.height
    } else {
        // Bottom taskbar / bottom panel: open immediately above the tray icon.
        anchor.y - popover.height
    };
    let min_y = work_area.y + margin;
    let max_y = (work_area.y + work_area.height - popover.height - margin).max(min_y);
    let clamped_y = raw_y.clamp(min_y, max_y);

    PhysicalPosition::new(clamped_x.round() as i32, clamped_y.round() as i32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn positions_popover_above_windows_taskbar_and_clamps_to_work_area() {
        let monitor = PixelRect {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
        };
        let work_area = PixelRect {
            x: 0.0,
            y: 0.0,
            width: 1920.0,
            height: 1032.0,
        };
        let popover = PixelSize {
            width: 268.0,
            height: 240.0,
        };

        let pos = compute_popover_position(
            PixelRect {
                x: 1850.0,
                y: 1032.0,
                width: 32.0,
                height: 48.0,
            },
            popover,
            work_area,
            monitor,
            0.0,
        );
        assert_eq!(pos, PhysicalPosition::new(1652, 792));

        let hidpi_monitor = PixelRect {
            x: 0.0,
            y: 0.0,
            width: 2880.0,
            height: 1620.0,
        };
        let hidpi_work = PixelRect {
            x: 0.0,
            y: 0.0,
            width: 2880.0,
            height: 1548.0,
        };
        let hidpi_popover = PixelSize {
            width: 504.0,
            height: 360.0,
        };
        let hidpi_pos = compute_popover_position(
            PixelRect {
                x: 2400.0,
                y: 1548.0,
                width: 48.0,
                height: 72.0,
            },
            hidpi_popover,
            hidpi_work,
            hidpi_monitor,
            0.0,
        );
        assert_eq!(hidpi_pos, PhysicalPosition::new(2172, 1188));
    }

    #[test]
    fn positions_popover_below_macos_menu_bar_and_on_secondary_negative_monitor() {
        let monitor = PixelRect {
            x: -2560.0,
            y: 0.0,
            width: 2560.0,
            height: 1600.0,
        };
        let work_area = PixelRect {
            x: -2560.0,
            y: 50.0,
            width: 2560.0,
            height: 1550.0,
        };
        let popover = PixelSize {
            width: 672.0,
            height: 480.0,
        };
        let pos = compute_popover_position(
            PixelRect {
                x: -400.0,
                y: 0.0,
                width: 44.0,
                height: 50.0,
            },
            popover,
            work_area,
            monitor,
            0.0,
        );
        assert_eq!(pos, PhysicalPosition::new(-714, 50));

        let clamped_right = compute_popover_position(
            PixelRect {
                x: -100.0,
                y: 0.0,
                width: 44.0,
                height: 50.0,
            },
            popover,
            work_area,
            monitor,
            0.0,
        );
        assert_eq!(clamped_right, PhysicalPosition::new(-672, 50));

        let win_pos = compute_popover_position(
            PixelRect {
                x: 10.0,
                y: 900.0,
                width: 40.0,
                height: 40.0,
            },
            PixelSize {
                width: 268.0,
                height: 240.0,
            },
            PixelRect {
                x: 0.0,
                y: 0.0,
                width: 1920.0,
                height: 1032.0,
            },
            PixelRect {
                x: 0.0,
                y: 0.0,
                width: 1920.0,
                height: 1080.0,
            },
            0.0,
        );
        assert_eq!(win_pos, PhysicalPosition::new(0, 660));
    }
}
