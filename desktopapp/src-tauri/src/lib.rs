//! Carpathum Grid desktop shell. Kept minimal (SPEC desktopapp §1): the OAuth loopback listener and
//! the OS keychain. Everything else is TypeScript.

mod keychain;
mod oauth;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(oauth::Pending::default())
        .invoke_handler(tauri::generate_handler![
            oauth::oauth_listen,
            oauth::oauth_wait,
            keychain::keychain_get,
            keychain::keychain_set,
            keychain::keychain_delete
        ])
        .run(tauri::generate_context!())
        .expect("error while running the Carpathum Grid desktop app");
}
