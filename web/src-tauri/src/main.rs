//! The szeel editor: a Tauri shell around the Svelte UI in `web/src`.
//!
//! The UI does all editing; this side parses and renders scenes with the
//! `szeel` crate, reads and writes files, and watches the open file for
//! changes made by other programs.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod analyze;

use std::fs;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Instant;

use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, State};

/// Parses a scene and outlines its paths.
#[tauri::command]
async fn analyze(src: String) -> Result<analyze::Analysis, String> {
    tauri::async_runtime::spawn_blocking(move || analyze::analyze(&src))
        .await
        .map_err(|e| e.to_string())
}

/// Renders a scene at `scale` times its size. Returns straight RGBA bytes,
/// preceded by the width and height as little-endian `u32`s and the render
/// time in milliseconds as a little-endian `f32`; or nothing if the scene
/// has errors.
#[tauri::command]
async fn render(src: String, scale: f64) -> Result<Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let t0 = Instant::now();
        let Ok(scene) = analyze::scene(&src, scale) else {
            return Vec::new();
        };
        let canvas = szeel::render::render(&scene);
        let ms = t0.elapsed().as_secs_f32() * 1000.0;
        let (w, h) = (canvas.width, canvas.height);
        let mut out = Vec::with_capacity(12 + w * h * 4);
        out.extend_from_slice(&(w as u32).to_le_bytes());
        out.extend_from_slice(&(h as u32).to_le_bytes());
        out.extend_from_slice(&ms.to_le_bytes());
        for y in 0..h {
            for x in 0..w {
                out.extend_from_slice(&canvas.pixel(x, y));
            }
        }
        out
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(Response::new(bytes))
}

/// Renders a scene at `scale` times its size and writes it to `path` as PNG.
#[tauri::command]
async fn export_png(src: String, scale: f64, path: PathBuf) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let scene = analyze::scene(&src, scale)?;
        let canvas = szeel::render::render(&scene);
        let file = fs::File::create(&path).map_err(|e| e.to_string())?;
        canvas.write_png(BufWriter::new(file)).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Reformats a scene's source.
#[tauri::command]
fn format(src: String) -> Result<String, String> {
    szeel::format::format(&src).map_err(|e| e.to_string())
}

#[tauri::command]
fn read_text(path: PathBuf) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| e.to_string())
}

/// Writes `text` to `path` through a temporary file in the same directory,
/// so a crash or power cut mid-write never leaves a truncated scene behind.
/// If `path` is a symlink, the file it points to is replaced, not the link.
#[tauri::command]
fn write_text(path: PathBuf, text: String) -> Result<(), String> {
    write_atomic(&path, text.as_bytes()).map_err(|e| e.to_string())
}

fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    // `canonicalize` fails for a file that doesn't exist yet: write it as named.
    let path = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let name = path
        .file_name()
        .ok_or_else(|| std::io::Error::other("Not a file path"))?
        .to_string_lossy();
    let tmp = path.with_file_name(format!(".{name}.szeel-tmp"));
    let result = (|| {
        let mut file = fs::File::create(&tmp)?;
        file.write_all(bytes)?;
        if let Ok(meta) = fs::metadata(&path) {
            file.set_permissions(meta.permissions())?;
        }
        // On disk before the rename, or a power cut could leave the new name
        // pointing at an empty file.
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, &path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
        return result;
    }
    // Make the rename itself durable (best effort; not possible everywhere).
    if let Some(dir) = path.parent().filter(|d| !d.as_os_str().is_empty())
        && let Ok(d) = fs::File::open(dir)
    {
        let _ = d.sync_all();
    }
    Ok(())
}

/// The scene file named on the command line, if any.
#[tauri::command]
fn initial_file() -> Option<PathBuf> {
    let arg = std::env::args_os().skip(1).find(|a| !a.to_string_lossy().starts_with('-'))?;
    std::path::absolute(arg).ok()
}

/// The watcher for the open file, if there is one.
#[derive(Default)]
struct Watch(Mutex<Option<RecommendedWatcher>>);

/// Watches `path`, replacing any earlier watch, and emits `file-changed`
/// when it changes. `None` stops watching.
///
/// Watches the directory rather than the file, since many programs save by
/// writing a new file and renaming it over the old one.
#[tauri::command]
fn watch(path: Option<PathBuf>, app: AppHandle, state: State<Watch>) -> Result<(), String> {
    let mut slot = state.0.lock().unwrap();
    *slot = None;
    let Some(path) = path else { return Ok(()) };
    let dir = path.parent().filter(|d| !d.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let target = path.clone();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        let Ok(ev) = res else { return };
        if matches!(ev.kind, EventKind::Access(_)) {
            return;
        }
        if ev.paths.contains(&target) {
            let _ = app.emit("file-changed", &target);
        }
    })
    .map_err(|e| e.to_string())?;
    watcher.watch(dir, RecursiveMode::NonRecursive).map_err(|e| e.to_string())?;
    *slot = Some(watcher);
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Watch::default())
        .invoke_handler(tauri::generate_handler![
            analyze,
            render,
            export_png,
            format,
            read_text,
            write_text,
            initial_file,
            watch,
        ])
        .run(tauri::generate_context!())
        .expect("error while running the szeel editor");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_atomic_replaces_and_follows_symlinks() {
        let dir = std::env::temp_dir().join(format!("szeel-write-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let real = dir.join("scene.kdl");
        write_atomic(&real, b"one").unwrap();
        write_atomic(&real, b"two").unwrap();
        assert_eq!(fs::read_to_string(&real).unwrap(), "two");
        #[cfg(unix)]
        {
            let link = dir.join("link.kdl");
            std::os::unix::fs::symlink(&real, &link).unwrap();
            write_atomic(&link, b"three").unwrap();
            assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
            assert_eq!(fs::read_to_string(&real).unwrap(), "three");
        }
        let names: Vec<_> = fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert!(names.iter().all(|n| !n.to_string_lossy().ends_with(".szeel-tmp")), "{names:?}");
        fs::remove_dir_all(&dir).unwrap();
    }
}
