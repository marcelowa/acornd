//! The menus (acornd, Edit, Window, Help) and the tray icon. Desktop only.

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindowBuilder};

pub fn install<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let settings = MenuItem::with_id(app, "settings", "Settings…", true, Some("CmdOrCtrl+,"))?;
    let shortcuts = MenuItem::with_id(
        app,
        "shortcuts",
        "Keyboard shortcuts",
        true,
        Some("CmdOrCtrl+/"),
    )?;

    let app_menu = Submenu::with_items(
        app,
        "acornd",
        true,
        &[
            &PredefinedMenuItem::about(app, None, None)?,
            &PredefinedMenuItem::separator(app)?,
            &settings,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;

    let edit_menu = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;

    let window_menu = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &PredefinedMenuItem::fullscreen(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;

    let help_menu = Submenu::with_items(app, "Help", true, &[&shortcuts])?;

    let menu = Menu::with_items(app, &[&app_menu, &edit_menu, &window_menu, &help_menu])?;
    app.set_menu(menu)?;

    app.on_menu_event(|app, event| match event.id().as_ref() {
        "settings" => {
            let _ = open_window(app, "settings");
        }
        "shortcuts" => {
            let _ = app.emit("menu", "shortcuts");
        }
        _ => {}
    });

    if let Some(icon) = app.default_window_icon().cloned() {
        let open = MenuItem::with_id(app, "tray-open", "Open acornd", true, None::<&str>)?;
        let tray_menu = Menu::with_items(
            app,
            &[
                &open,
                &PredefinedMenuItem::separator(app)?,
                &PredefinedMenuItem::quit(app, None)?,
            ],
        )?;
        TrayIconBuilder::with_id("main-tray")
            .icon(icon)
            .tooltip("acornd")
            .menu(&tray_menu)
            .show_menu_on_left_click(true)
            .on_menu_event(|app, event| {
                if event.id().as_ref() == "tray-open" {
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.show();
                        let _ = window.set_focus();
                    }
                }
            })
            .build(app)?;
    }

    Ok(())
}

/// Open a secondary window, or focus it when it is already open. The view picks the page from
/// the window label; the main window is labelled `main`.
pub fn open_window<R: Runtime>(app: &AppHandle<R>, name: &str) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(name) {
        let _ = window.show();
        let _ = window.set_focus();
        return Ok(());
    }
    let (title, width, height, min_width, min_height) = match name {
        "settings" => ("Settings", 1200.0, 780.0, 900.0, 600.0),
        "workspaces" => ("Workspaces", 1200.0, 760.0, 920.0, 560.0),
        "runs" => ("Runs — all workspaces", 1240.0, 800.0, 1000.0, 620.0),
        "gateways" => ("Gateways", 1120.0, 740.0, 900.0, 600.0),
        "onboarding" => ("acornd", 640.0, 760.0, 560.0, 560.0),
        other => return Err(format!("unknown window: {other}")),
    };
    #[allow(unused_mut)]
    let mut builder = WebviewWindowBuilder::new(app, name, WebviewUrl::App("index.html".into()))
        .title(title)
        .inner_size(width, height)
        .min_inner_size(min_width, min_height)
        .resizable(true);
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
    }
    builder
        .build()
        .map(|_| ())
        .map_err(|error| error.to_string())
}
