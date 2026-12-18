use crate::CommandError;
use tauri::{menu::{Menu, MenuItem}, tray::{TrayIconBuilder, TrayIconEvent, MouseButton, MouseButtonState}, AppHandle, Emitter, Manager};

pub fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

// The webview only hides the window once the OS tray has been installed.
#[tauri::command]
pub async fn set_tray(app: AppHandle, enabled: bool, chinese: bool) -> Result<(), CommandError> {
    let id = "octopus";
    if !enabled {
        app.remove_tray_by_id(id);
        return Ok(());
    }
    let error = |e: tauri::Error| CommandError::new("tray_unavailable", e.to_string());
    let open = MenuItem::with_id(&app, "show", if chinese { "打开 Octopus" } else { "Open Octopus" }, true, None::<&str>).map_err(error)?;
    let quit = MenuItem::with_id(&app, "quit", if chinese { "退出" } else { "Quit" }, true, None::<&str>).map_err(error)?;
    let menu = Menu::with_items(&app, &[&open, &quit]).map_err(error)?;
    if let Some(tray) = app.tray_by_id(id) {
        return tray.set_menu(Some(menu)).map_err(error);
    }
    let icon = app.default_window_icon().ok_or_else(|| CommandError::new("tray_unavailable", "Missing application icon"))?;
    TrayIconBuilder::with_id(id)
        .tooltip("Octopus").icon(icon.clone()).menu(&menu).show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => show(app),
            "quit" => { show(app); let _ = app.emit("octopus://quit", ()); }
            _ => (),
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(event, TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }) {
                show(tray.app_handle());
            }
        })
        .build(&app).map_err(error)?;
    Ok(())
}
