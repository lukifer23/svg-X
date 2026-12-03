#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::path::Path;

const MAX_EXPORT_BYTES: usize = 25 * 1024 * 1024;

#[derive(Serialize)]
struct Saved {
    success: bool,
}

fn export_format(format: &str) -> Result<(&'static str, &'static str), String> {
    match format {
        "svg" => Ok(("SVG Files", "svg")),
        "eps" => Ok(("EPS Files", "eps")),
        "dxf" => Ok(("DXF Files", "dxf")),
        "json" => Ok(("JSON Path Files", "json")),
        _ => Err("Unsupported export format".into()),
    }
}

fn default_export_name(name: &str, extension: &str) -> String {
    let basename = Path::new(name)
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("image");
    let cleaned: String = basename
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '_' | '-'))
        .take(200)
        .collect();
    let base = if cleaned.is_empty() {
        "image"
    } else {
        &cleaned
    };
    format!("{base}.{extension}")
}

#[tauri::command]
fn app_version(app: tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
async fn save_export(
    default_name: String,
    format: String,
    content: String,
) -> Result<Option<Saved>, String> {
    let (label, extension) = export_format(&format)?;
    if content.len() > MAX_EXPORT_BYTES {
        return Err("Export exceeds the 25 MB limit".into());
    }
    let name = default_export_name(&default_name, extension);
    tauri::async_runtime::spawn_blocking(move || {
        let selected = rfd::FileDialog::new()
            .set_file_name(name)
            .add_filter(label, &[extension])
            .save_file();
        match selected {
            None => Ok(None),
            Some(path) => {
                std::fs::write(path, content).map_err(|e| e.to_string())?;
                Ok(Some(Saved { success: true }))
            }
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![app_version, save_export])
        .run(tauri::generate_context!())
        .expect("error running SVG-X desktop");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_names_and_formats_are_bounded() {
        assert_eq!(default_export_name("../a.svg", "svg"), "a.svg");
        assert_eq!(default_export_name("???.svg", "svg"), "image.svg");
        assert!(export_format("../svg").is_err());
        assert_eq!(export_format("dxf").unwrap().1, "dxf");
    }
}
