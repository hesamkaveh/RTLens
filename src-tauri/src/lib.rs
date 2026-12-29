//! RTLens application shell: trigger, capture, analyse, present.

mod antigravity;
mod capture;
mod config;
mod hotkey;
mod tray;
mod window;

use capture::{Capturer, DEFAULT_BUDGET};
use config::Settings;
use rtlens_core::{Doc, Options};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, Runtime, WindowEvent};
use tauri_plugin_global_shortcut::ShortcutState;
use tauri_plugin_notification::NotificationExt;

/// Shown if the frontend never reports its measured height, so a rendering bug cannot
/// leave the user with a hotkey that silently does nothing.
const PRESENT_FALLBACK: Duration = Duration::from_millis(300);
const FALLBACK_HEIGHT: f64 = 320.0;

pub struct RtState {
    settings: Mutex<Settings>,
    /// Raw captured text, retained so engine toggles can re-run without re-capturing.
    last_raw: Mutex<String>,
    last_doc: Mutex<Option<Doc>>,
    capturer: Box<dyn Capturer>,
    /// Whether we already informed the user in this session that closing Settings keeps
    /// RTLens running in the background.
    notified_background: AtomicBool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DocPayload {
    doc: Doc,
    settings: Settings,
    source_app: Option<String>,
    /// False when the OS is withholding the permission needed to capture a selection.
    can_capture: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TriggerAction {
    /// Dismiss the HUD window.
    Dismiss,
    /// Update the HUD window with the captured content.
    Update,
}

/// Decide whether pressing the global hotkey should update the HUD or dismiss it.
pub fn decide_trigger_action(
    is_hud_visible: bool,
    is_pinned: bool,
    has_selection: bool,
    new_text: &str,
    last_text: &str,
) -> TriggerAction {
    if !is_hud_visible {
        return TriggerAction::Update;
    }
    if !is_pinned {
        return TriggerAction::Dismiss;
    }
    if !has_selection || new_text.trim() == last_text.trim() {
        TriggerAction::Dismiss
    } else {
        TriggerAction::Update
    }
}

/// Capture, analyse and show. Safe to call from any thread.
pub fn trigger<R: Runtime>(app: &AppHandle<R>) {
    let is_hud_visible = window::is_visible(app);
    let is_pinned = {
        let state = app.state::<RtState>();
        let settings = state.settings.lock().expect("settings lock");
        !settings.dismiss_on_blur
    };

    // If the HUD is visible and not pinned, putting it away is instantaneous.
    if is_hud_visible && !is_pinned {
        window::hide(app);
        return;
    }

    let app = app.clone();
    // Capture blocks for as long as the target application takes to answer, so it must
    // never run on the UI thread.
    std::thread::spawn(move || {
        let started = Instant::now();
        let state = app.state::<RtState>();
        let settings = state.settings.lock().expect("settings lock").clone();

        let captured = state.capturer.capture(DEFAULT_BUDGET, settings.clipboard_fallback);
        let can_capture = state.capturer.can_synthesize();

        let has_selection =
            captured.source == rtlens_core::CaptureSource::Selection && !captured.text.trim().is_empty();
        let last_raw = state.last_raw.lock().expect("raw lock").clone();

        if decide_trigger_action(is_hud_visible, is_pinned, has_selection, &captured.text, &last_raw)
            == TriggerAction::Dismiss
        {
            window::hide(&app);
            return;
        }

        let doc = rtlens_core::process(&captured.text, &settings.engine, captured.source);

        *state.last_raw.lock().expect("raw lock") = captured.text;
        *state.last_doc.lock().expect("doc lock") = Some(doc.clone());

        let payload = DocPayload { doc, settings, source_app: captured.app, can_capture };
        if let Err(e) = app.emit_to(window::HUD, "rtlens://doc", payload) {
            tracing::error!("could not deliver document to the HUD: {e}");
        }
        tracing::debug!("capture to emit: {:?}", started.elapsed());

        let fallback = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(PRESENT_FALLBACK);
            if !window::is_visible(&fallback) {
                tracing::warn!("frontend did not report a height; presenting at default size");
                window::present(&fallback, FALLBACK_HEIGHT);
            }
        });
    });
}

fn should_open_settings_on_launch(args: &[String]) -> bool {
    !args.iter().any(|arg| arg == "--autostart")
}

#[cfg(target_os = "windows")]
fn ensure_windows_aumid(identifier: &str) {
    use std::ptr;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, REG_SZ,
    };

    let wide = |s: &str| -> Vec<u16> { s.encode_utf16().chain(std::iter::once(0)).collect() };
    let subkey = wide(&format!("Software\\Classes\\AppUserModelId\\{identifier}"));
    let name = wide("DisplayName");
    let value = wide("RTLens");
    let mut hkey: HKEY = ptr::null_mut();

    unsafe {
        if RegCreateKeyW(HKEY_CURRENT_USER, subkey.as_ptr(), &mut hkey) == 0 {
            let _ = RegSetValueExW(
                hkey,
                name.as_ptr(),
                0,
                REG_SZ,
                value.as_ptr() as *const u8,
                (value.len() * std::mem::size_of::<u16>()) as u32,
            );
            let _ = RegCloseKey(hkey);
        }
    }
}

fn notify_running_in_background<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<RtState>();
    if state.notified_background.swap(true, Ordering::SeqCst) {
        return;
    }
    #[cfg(target_os = "windows")]
    ensure_windows_aumid(&app.config().identifier);
    let shortcut = state.settings.lock().expect("settings lock").shortcut.clone();
    let tray_location = if cfg!(target_os = "macos") { "menu bar" } else { "system tray" };
    let body = format!(
        "RTLens is still running in the {tray_location}. Press {shortcut} anytime, or click the tray icon to reopen Settings or quit."
    );
    if let Err(error) = app.notification().builder().title("RTLens minimized to background").body(body).show()
    {
        tracing::warn!("could not show background notification: {error}");
    }
}

#[cfg(target_os = "macos")]
fn should_open_settings_on_reopen(has_visible_windows: bool) -> bool {
    !has_visible_windows
}

// ---------------------------------------------------------------------------- commands

/// The frontend has rendered and measured itself; reveal the window at that height.
#[tauri::command]
fn hud_ready<R: Runtime>(app: AppHandle<R>, height: f64) {
    window::present(&app, height);
}

#[tauri::command]
fn hide_hud<R: Runtime>(app: AppHandle<R>) {
    window::hide(&app);
}

/// Tell every window that settings changed.
///
/// Without this the HUD and the settings window each hold their own copy, so changing a
/// setting would not affect a HUD that is already on screen.
fn broadcast_settings<R: Runtime>(app: &AppHandle<R>, settings: &Settings) {
    if let Err(e) = app.emit("rtlens://settings", settings) {
        tracing::warn!("could not broadcast settings: {e}");
    }
}

#[tauri::command]
fn get_settings<R: Runtime>(app: AppHandle<R>) -> Settings {
    app.state::<RtState>().settings.lock().expect("settings lock").clone()
}

#[tauri::command]
fn save_settings<R: Runtime>(app: AppHandle<R>, settings: Settings) -> Result<Settings, String> {
    let previous = {
        let state = app.state::<RtState>();
        let current = state.settings.lock().expect("settings lock").clone();
        current.shortcut
    };

    if previous != settings.shortcut {
        hotkey::rebind(&app, Some(&previous), &settings.shortcut)?;
    }

    config::save(&app, &settings)?;
    let ag = app.state::<antigravity::Antigravity>();
    ag.set_enabled(settings.antigravity_rtl);
    ag.set_typography(antigravity::Typography {
        font_scale: settings.antigravity_font_scale,
        line_height: settings.antigravity_line_height,
    });
    *app.state::<RtState>().settings.lock().expect("settings lock") = settings.clone();
    broadcast_settings(&app, &settings);
    Ok(settings)
}

/// Re-run the engine over the text already captured, with different toggles.
#[tauri::command]
fn set_engine<R: Runtime>(app: AppHandle<R>, engine: Options) -> Result<Doc, String> {
    let state = app.state::<RtState>();
    let raw = state.last_raw.lock().expect("raw lock").clone();
    let source = state
        .last_doc
        .lock()
        .expect("doc lock")
        .as_ref()
        .map(|d| d.source)
        .unwrap_or(rtlens_core::CaptureSource::Empty);

    let doc = rtlens_core::process(&raw, &engine, source);
    *state.last_doc.lock().expect("doc lock") = Some(doc.clone());

    let mut settings = state.settings.lock().expect("settings lock");
    settings.engine = engine;
    let snapshot = settings.clone();
    drop(settings);
    config::save(&app, &snapshot)?;
    broadcast_settings(&app, &snapshot);

    Ok(doc)
}

/// Update the dismiss_on_blur setting, persist it, and broadcast to all windows.
#[tauri::command]
fn set_dismiss_on_blur<R: Runtime>(app: AppHandle<R>, dismiss_on_blur: bool) -> Result<bool, String> {
    let state = app.state::<RtState>();
    let mut settings = state.settings.lock().expect("settings lock");
    settings.dismiss_on_blur = dismiss_on_blur;
    let snapshot = settings.clone();
    drop(settings);
    config::save(&app, &snapshot)?;
    broadcast_settings(&app, &snapshot);
    Ok(snapshot.dismiss_on_blur)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PlatformInfo {
    os: &'static str,
    antigravity_launch_cmd: String,
}

#[tauri::command]
fn platform_info() -> PlatformInfo {
    PlatformInfo { os: std::env::consts::OS, antigravity_launch_cmd: antigravity::launch_command() }
}

#[tauri::command]
fn antigravity_status<R: Runtime>(app: AppHandle<R>) -> antigravity::Status {
    app.state::<antigravity::Antigravity>().status()
}

#[tauri::command]
async fn launch_antigravity() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(antigravity::launch_with_debugging)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn accessibility_status() -> bool {
    #[cfg(target_os = "macos")]
    {
        capture::macos::accessibility_trusted()
    }
    #[cfg(not(target_os = "macos"))]
    {
        true
    }
}

/// Send the user to the exact pane they need, rather than describing where it is.
#[tauri::command]
fn open_accessibility_settings<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        capture::macos::request_accessibility_permission();
        use tauri_plugin_opener::OpenerExt;
        app.opener()
            .open_url(
                "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
                None::<&str>,
            )
            .map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Ok(())
    }
}

#[tauri::command]
fn request_accessibility_permission() -> bool {
    #[cfg(target_os = "macos")]
    {
        capture::macos::request_accessibility_permission()
    }
    #[cfg(not(target_os = "macos"))]
    {
        true
    }
}

// ------------------------------------------------------------------------------- setup

pub fn run() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "rtlens=info".into()),
        )
        .init();

    tauri::Builder::default()
        // Must be registered first so a second launch exits before touching hotkeys or tray.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            tracing::info!("second instance detected; focusing existing settings window");
            if let Err(error) = window::open_settings(app) {
                tracing::error!("failed to open settings on second instance launch: {error}");
            }
        }))
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--autostart"]),
        ))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    // Fire on press only; acting on release too would trigger twice.
                    if event.state() == ShortcutState::Pressed {
                        trigger(app);
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            hud_ready,
            hide_hud,
            get_settings,
            save_settings,
            set_engine,
            set_dismiss_on_blur,
            platform_info,
            antigravity_status,
            launch_antigravity,
            accessibility_status,
            request_accessibility_permission,
            open_accessibility_settings,
        ])
        .setup(|app| {
            let handle = app.handle().clone();

            // No dock icon, and dismissing the HUD hands focus back to the app the user
            // was actually working in.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let settings = config::load(&handle);
            app.manage(antigravity::Antigravity::start(
                settings.antigravity_rtl,
                antigravity::Typography {
                    font_scale: settings.antigravity_font_scale,
                    line_height: settings.antigravity_line_height,
                },
            ));
            app.manage(RtState {
                last_raw: Mutex::new(String::new()),
                last_doc: Mutex::new(None),
                capturer: capture::platform(),
                settings: Mutex::new(settings.clone()),
                notified_background: AtomicBool::new(false),
            });

            match hotkey::rebind(&handle, None, &settings.shortcut) {
                Ok(()) => tracing::info!("trigger bound to {}", settings.shortcut),
                Err(e) => {
                    tracing::error!("{e}");
                    // Fall back to the default so the app is never left with no trigger.
                    if settings.shortcut != config::default_shortcut() {
                        let _ = hotkey::rebind(&handle, None, &config::default_shortcut());
                    }
                }
            }

            #[cfg(target_os = "macos")]
            tracing::info!(
                "accessibility access: {}",
                if capture::macos::accessibility_trusted() { "granted" } else { "NOT granted" }
            );

            if let Some(hud) = window::hud(&handle) {
                window::apply_effects(&hud);
                // Debug builds only: RTLENS_DEVTOOLS=1 shows the HUD at startup with the
                // inspector attached, which is the only practical way to debug a window
                // that is normally hidden.
                #[cfg(debug_assertions)]
                if std::env::var("RTLENS_DEVTOOLS").is_ok() {
                    let _ = hud.show();
                    let _ = hud.set_focus();
                    hud.open_devtools();
                }
                let dismiss_handle = handle.clone();
                hud.on_window_event(move |event| {
                    if let WindowEvent::Focused(false) = event {
                        let dismiss = dismiss_handle
                            .state::<RtState>()
                            .settings
                            .lock()
                            .expect("settings lock")
                            .dismiss_on_blur;
                        if dismiss {
                            window::hide(&dismiss_handle);
                        }
                    }
                });
            }

            tray::build(&handle)?;

            let args: Vec<String> = std::env::args().collect();
            if should_open_settings_on_launch(&args) {
                if let Err(error) = window::open_settings(&handle) {
                    tracing::error!("could not open settings on launch: {error}");
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the HUD or Settings hides it instead of tearing down the app, so
            // RTLens keeps listening for the global hotkey in the background.
            if let WindowEvent::CloseRequested { api, .. } = event {
                match window.label() {
                    window::HUD => {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                    window::SETTINGS => {
                        api.prevent_close();
                        let _ = window.hide();
                        notify_running_in_background(window.app_handle());
                    }
                    _ => {}
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building RTLens")
        .run(|app, event| {
            #[cfg(not(target_os = "macos"))]
            let _ = app;
            match event {
                #[cfg(target_os = "macos")]
                tauri::RunEvent::Reopen { has_visible_windows, .. }
                    if should_open_settings_on_reopen(has_visible_windows) =>
                {
                    if let Err(error) = window::open_settings(app) {
                        tracing::error!("failed to open settings after Dock activation: {error}");
                    }
                }
                _ => {}
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn launch_opens_settings_unless_autostarted() {
        assert!(should_open_settings_on_launch(&["rtlens".to_string()]));
        assert!(!should_open_settings_on_launch(&["rtlens".to_string(), "--autostart".to_string()]));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn dock_reopen_opens_settings_when_all_windows_are_hidden() {
        assert!(should_open_settings_on_reopen(false));
        assert!(!should_open_settings_on_reopen(true));
    }

    #[test]
    fn trigger_action_opens_when_hidden() {
        assert_eq!(decide_trigger_action(false, false, true, "foo", "bar"), TriggerAction::Update);
        assert_eq!(decide_trigger_action(false, true, true, "foo", "bar"), TriggerAction::Update);
    }

    #[test]
    fn trigger_action_dismisses_unpinned_hud_when_visible() {
        assert_eq!(decide_trigger_action(true, false, true, "new", "old"), TriggerAction::Dismiss);
    }

    #[test]
    fn trigger_action_pinned_hud_updates_on_new_selection() {
        assert_eq!(decide_trigger_action(true, true, true, "متن جدید", "متن قدیمی"), TriggerAction::Update);
    }

    #[test]
    fn trigger_action_pinned_hud_dismisses_when_no_selection() {
        assert_eq!(decide_trigger_action(true, true, false, "", "متن قدیمی"), TriggerAction::Dismiss);
    }

    #[test]
    fn trigger_action_pinned_hud_dismisses_when_same_text_triggered_again() {
        assert_eq!(
            decide_trigger_action(true, true, true, "متن تکراری", "متن تکراری"),
            TriggerAction::Dismiss
        );
        assert_eq!(
            decide_trigger_action(true, true, true, "  متن تکراری\n", "متن تکراری"),
            TriggerAction::Dismiss
        );
    }
}
