// Prevents an extra console window on Windows in release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    matter_desktop_lib::run(tauri::generate_context!(), matter_desktop_lib::Edition::default())
}
