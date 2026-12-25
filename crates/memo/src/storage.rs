use std::fs::{self, File};
use std::io::{self, Write};
use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::model::Memo;

pub type Result<T> = std::result::Result<T, MemoError>;

#[derive(Debug)]
pub enum MemoError {
    Io(io::Error),
    InvalidPath(String),
    NotFound(i64),
    InvalidData(String),
    Conflict(String),
}

impl std::fmt::Display for MemoError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(error) => write!(f, "{error}"),
            Self::InvalidPath(path) => write!(f, "invalid memo path: {path}"),
            Self::NotFound(id) => write!(f, "memo {id} not found"),
            Self::InvalidData(message) => write!(f, "invalid memo data: {message}"),
            Self::Conflict(message) => write!(f, "memo conflict: {message}"),
        }
    }
}

impl std::error::Error for MemoError {}

impl From<io::Error> for MemoError {
    fn from(value: io::Error) -> Self {
        Self::Io(value)
    }
}

#[derive(Debug, Default, Eq, PartialEq)]
pub struct Frontmatter {
    pub time: String,
    pub created: String,
    pub modified: String,
    pub title: String,
    pub tags: Vec<String>,
}

pub fn resolve_memo_dir(custom_path: Option<&Path>) -> Result<PathBuf> {
    let dir = match custom_path {
        Some(path) => path.to_path_buf(),
        None => memopaws_core::paths::memos_dir()
            .map_err(|error| MemoError::InvalidData(error.to_string()))?,
    };
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

pub fn sanitize_filename(title: &str, id: i64) -> String {
    let mut safe = String::with_capacity(title.len());
    let mut previous_underscore = false;
    for character in title.chars() {
        let invalid = character.is_control() || matches!(character, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*');
        let character = if invalid { '_' } else { character };
        if character == '_' {
            if !previous_underscore {
                safe.push(character);
            }
            previous_underscore = true;
        } else {
            safe.push(character);
            previous_underscore = false;
        }
    }
    let safe = safe.trim().trim_matches(|c| matches!(c, '_' | '.' | ' '));
    format!("{}_{}.md", if safe.is_empty() { "memo" } else { safe }, id)
}

pub fn safe_memo_path(memo_dir: &Path, filename: &str) -> Result<PathBuf> {
    let path = Path::new(filename);
    if filename.is_empty()
        || path.extension().and_then(|value| value.to_str()) != Some("md")
        || path.components().count() != 1
        || !matches!(path.components().next(), Some(Component::Normal(_)))
    {
        return Err(MemoError::InvalidPath(filename.into()));
    }
    Ok(memo_dir.join(path))
}

pub fn parse_frontmatter(text: &str) -> Result<(Frontmatter, String)> {
    if !text.starts_with("---") {
        return Ok((Frontmatter::default(), text.to_string()));
    }
    let Some(remainder) = text.strip_prefix("---\n").or_else(|| text.strip_prefix("---\r\n")) else {
        return Ok((Frontmatter::default(), text.to_string()));
    };
    let Some((raw_metadata, content)) = remainder.split_once("\n---") else {
        return Ok((Frontmatter::default(), text.to_string()));
    };
    let mut metadata = Frontmatter::default();
    for line in raw_metadata.lines() {
        let Some((key, value)) = line.split_once(':') else { continue };
        let value = value.trim().to_string();
        match key.trim() {
            "time" => metadata.time = value,
            "created" => metadata.created = value,
            "modified" => metadata.modified = value,
            "title" => metadata.title = value,
            "tags" => metadata.tags = value.split(',').map(str::trim).filter(|tag| !tag.is_empty()).map(String::from).collect(),
            _ => {}
        }
    }
    // Two strips, not a repeat: `split_once("\n---")` leaves the newline that
    // ends the closing delimiter *and* the blank line `build_frontmatter` writes
    // after it (`"---\n\n"`). Dropping either one leaves the body indented by a
    // stray newline.
    let content = content.strip_prefix("\r\n").or_else(|| content.strip_prefix('\n')).unwrap_or(content);
    let content = content.strip_prefix("\r\n").or_else(|| content.strip_prefix('\n')).unwrap_or(content);
    Ok((metadata, content.trim_end_matches(['\r', '\n']).to_string()))
}

pub fn build_frontmatter(memo: &Memo) -> String {
    let created = if memo.created.is_empty() { &memo.time } else { &memo.created };
    let modified = if memo.modified.is_empty() { &memo.time } else { &memo.modified };
    let title = memo.title.replace(['\r', '\n'], " ");
    let tags = memo.tags.iter().map(|tag| tag.replace([',', '\r', '\n'], " ")).collect::<Vec<_>>().join(", ");
    let mut output = format!("---\ntitle: {title}\ncreated: {created}\nmodified: {modified}\n");
    if !memo.time.is_empty() {
        output.push_str(&format!("time: {}\n", memo.time.replace(['\r', '\n'], " ")));
    }
    if !tags.is_empty() {
        output.push_str(&format!("tags: {tags}\n"));
    }
    output.push_str("---\n\n");
    output
}

pub fn list_memos(memo_dir: &Path) -> Result<Vec<Memo>> {
    fs::create_dir_all(memo_dir)?;
    let mut memos = Vec::new();
    for entry in fs::read_dir(memo_dir)? {
        let entry = entry?;
        let path = entry.path();
        if path.extension().and_then(|value| value.to_str()) != Some("md") || !entry.file_type()?.is_file() {
            continue;
        }
        match memo_from_file(&path) {
            Ok(memo) => memos.push(memo),
            Err(MemoError::InvalidData(_)) => continue,
            Err(MemoError::Io(error)) if error.kind() == io::ErrorKind::InvalidData => continue,
            Err(error) => return Err(error),
        }
    }
    let mut ids = HashSet::new();
    if let Some(duplicate) = memos.iter().find(|memo| !ids.insert(memo.id)) {
        return Err(MemoError::Conflict(format!("duplicate memo id {}", duplicate.id)));
    }
    memos.sort_by(|left, right| right.modified.cmp(&left.modified));
    Ok(memos)
}

#[derive(Clone, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
struct WorkspaceMetadata {
    #[serde(default)]
    pinned: HashSet<i64>,
    #[serde(default)]
    archived: HashSet<i64>,
}

#[derive(Debug, Default, Eq, PartialEq, serde::Serialize)]
pub struct BatchTagResult { pub updated: usize, pub failed: Vec<(i64, String)> }

static WORKSPACE_METADATA_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
static MEMO_WRITE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn workspace_metadata_path(memo_dir: &Path) -> PathBuf { memo_dir.join(".workspace.json") }

fn read_workspace_metadata(memo_dir: &Path) -> Result<WorkspaceMetadata> {
    let path = workspace_metadata_path(memo_dir);
    match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|error| MemoError::InvalidData(format!("workspace metadata is corrupt: {error}"))),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(WorkspaceMetadata::default()),
        Err(error) => Err(error.into()),
    }
}

fn write_workspace_metadata(memo_dir: &Path, metadata: &WorkspaceMetadata) -> Result<()> {
    let path = workspace_metadata_path(memo_dir);
    let bytes = serde_json::to_vec_pretty(metadata).map_err(|error| MemoError::InvalidData(error.to_string()))?;
    let text = String::from_utf8(bytes).map_err(|error| MemoError::InvalidData(error.to_string()))?;
    atomic_write_replace(&path, &text)
}

pub fn workspace_flags(memo_dir: &Path, id: i64) -> Result<(bool, bool)> {
    let _guard = WORKSPACE_METADATA_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let metadata = read_workspace_metadata(memo_dir)?;
    Ok((metadata.pinned.contains(&id), metadata.archived.contains(&id)))
}

pub fn workspace_flags_snapshot(memo_dir: &Path) -> Result<std::collections::HashMap<i64, (bool, bool)>> {
    let _guard = WORKSPACE_METADATA_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let metadata = read_workspace_metadata(memo_dir)?;
    let mut snapshot = std::collections::HashMap::new();
    for id in metadata.pinned.iter().chain(metadata.archived.iter()) {
        snapshot.insert(*id, (metadata.pinned.contains(id), metadata.archived.contains(id)));
    }
    Ok(snapshot)
}

pub fn set_workspace_flag(memo_dir: &Path, id: i64, flag: &str, value: bool) -> Result<()> {
    if !matches!(flag, "pinned" | "archived") { return Err(MemoError::InvalidData("unknown workspace flag".into())); }
    let _memo_guard = MEMO_WRITE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    read_memo(memo_dir, id)?;
    let _workspace_guard = WORKSPACE_METADATA_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut metadata = read_workspace_metadata(memo_dir)?;
    let values = if flag == "pinned" { &mut metadata.pinned } else { &mut metadata.archived };
    if value { values.insert(id); } else { values.remove(&id); }
    write_workspace_metadata(memo_dir, &metadata)
}

pub fn batch_update_tags(memo_dir: &Path, ids: &[i64], add: &[String], remove: &[String]) -> Result<BatchTagResult> {
    let _guard = MEMO_WRITE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut result = BatchTagResult::default();
    let mut seen = HashSet::new();
    for id in ids {
        if !seen.insert(*id) { continue; }
        match read_memo(memo_dir, *id).and_then(|mut memo| {
            memo.tags.retain(|tag| !remove.contains(tag));
            for tag in add {
                let tag = tag.trim().replace([',', '\r', '\n'], " ");
                if !tag.is_empty() && !memo.tags.contains(&tag) { memo.tags.push(tag); }
            }
            update_memo_unlocked(memo_dir, memo).map(|_| ())
        }) {
            Ok(()) => result.updated += 1,
            Err(error) => result.failed.push((*id, error.to_string())),
        }
    }
    Ok(result)
}

pub fn read_memo(memo_dir: &Path, id: i64) -> Result<Memo> {
    list_memos(memo_dir)?.into_iter().find(|memo| memo.id == id).ok_or(MemoError::NotFound(id))
}

pub fn create_memo(memo_dir: &Path, memo: Memo) -> Result<Memo> {
    let _guard = MEMO_WRITE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    fs::create_dir_all(memo_dir)?;
    if list_memos(memo_dir)?.iter().any(|existing| existing.id == memo.id) {
        return Err(MemoError::Conflict(format!("memo {} already exists", memo.id)));
    }
    let path = safe_memo_path(memo_dir, &sanitize_filename(&memo.title, memo.id))?;
    let text = build_frontmatter(&memo) + &memo.content;
    let saved = memo_from_text(&path, &text)?;
    atomic_write_new(&path, &text)?;
    Ok(saved)
}

pub fn update_memo(memo_dir: &Path, memo: Memo) -> Result<Memo> {
    let _guard = MEMO_WRITE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    update_memo_unlocked(memo_dir, memo)
}

/// Checks the complete saved snapshot under the same lock as the write. A
/// timestamp alone cannot distinguish same-second saves or tag-only changes.
pub fn update_memo_if_unchanged(memo_dir: &Path, memo: Memo, expected: &Memo) -> Result<Memo> {
    let _guard = MEMO_WRITE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let existing = read_memo(memo_dir, memo.id)?;
    if &existing != expected {
        return Err(MemoError::Conflict(format!("memo {} changed since it was opened", memo.id)));
    }
    replace_memo(memo_dir, memo, existing)
}

fn update_memo_unlocked(memo_dir: &Path, memo: Memo) -> Result<Memo> {
    let existing = read_memo(memo_dir, memo.id)?;
    replace_memo(memo_dir, memo, existing)
}

fn replace_memo(memo_dir: &Path, memo: Memo, existing: Memo) -> Result<Memo> {
    let filename = existing.file.ok_or_else(|| MemoError::InvalidData("memo filename missing".into()))?;
    let path = safe_memo_path(memo_dir, &filename)?;
    let text = build_frontmatter(&memo) + &memo.content;
    let saved = memo_from_text(&path, &text)?;
    // Snapshot the previous content before it is overwritten: identical content
    // does not accumulate entries, so no-op saves stay free.
    if existing.content != memo.content {
        crate::revisions::snapshot_revision(memo_dir, memo.id, &existing.content, &memo.modified)?;
    }
    atomic_write_replace(&path, &text)?;
    Ok(saved)
}

pub fn delete_memo(memo_dir: &Path, id: i64) -> Result<()> {
    let _memo_guard = MEMO_WRITE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let memo = read_memo(memo_dir, id)?;
    let filename = memo.file.ok_or_else(|| MemoError::InvalidData("memo filename missing".into()))?;
    let _workspace_guard = WORKSPACE_METADATA_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let metadata = read_workspace_metadata(memo_dir)?;
    let mut cleaned = metadata.clone();
    cleaned.pinned.remove(&id);
    cleaned.archived.remove(&id);
    if cleaned != metadata {
        write_workspace_metadata(memo_dir, &cleaned)?;
    }
    if let Err(error) = fs::remove_file(safe_memo_path(memo_dir, &filename)?) {
        if cleaned != metadata {
            let _ = write_workspace_metadata(memo_dir, &metadata);
        }
        return Err(error.into());
    }
    Ok(())
}

fn memo_from_file(path: &Path) -> Result<Memo> {
    memo_from_text(path, &fs::read_to_string(path)?)
}

fn memo_from_text(path: &Path, text: &str) -> Result<Memo> {
    let (metadata, content) = parse_frontmatter(text)?;
    let filename = path.file_name().and_then(|value| value.to_str()).ok_or_else(|| MemoError::InvalidData("non-UTF-8 filename".into()))?;
    let stem = path.file_stem().and_then(|value| value.to_str()).unwrap_or("memo");
    let id = stem.rsplit_once('_').and_then(|(_, id)| id.parse().ok()).unwrap_or_else(|| {
        fs::metadata(path).and_then(|value| value.modified()).ok().and_then(|value| value.duration_since(UNIX_EPOCH).ok()).map(|value| value.as_millis() as i64).unwrap_or(0)
    });
    let time = metadata.time;
    Ok(Memo {
        id,
        created: if metadata.created.is_empty() { time.clone() } else { metadata.created },
        modified: if metadata.modified.is_empty() { time.clone() } else { metadata.modified },
        time,
        title: if metadata.title.is_empty() { stem.to_string() } else { metadata.title },
        content,
        tags: metadata.tags,
        file: Some(filename.to_string()),
    })
}

pub(crate) fn write_migrated_memo(memo_dir: &Path, mut memo: Memo, filename: &str) -> Result<Memo> {
    let path = safe_memo_path(memo_dir, filename)?;
    memo.file = Some(filename.to_string());
    atomic_write_new(&path, &(build_frontmatter(&memo) + &memo.content))?;
    Ok(memo)
}

fn temporary_path(path: &Path) -> Result<PathBuf> {
    let parent = path.parent().ok_or_else(|| MemoError::InvalidPath(path.display().to_string()))?;
    let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
    Ok(parent.join(format!(".memo-{nonce}-{}.tmp", std::process::id())))
}

fn write_temporary(path: &Path, contents: &str) -> Result<PathBuf> {
    let temporary = temporary_path(path)?;
    let mut file = File::create(&temporary)?;
    file.write_all(contents.as_bytes())?;
    file.sync_all()?;
    Ok(temporary)
}

pub(crate) fn atomic_write_replace(path: &Path, contents: &str) -> Result<()> {
    atomic_write_replace_with(path, contents, replace_file)
}

fn atomic_write_replace_with<F>(path: &Path, contents: &str, replace: F) -> Result<()>
where
    F: FnOnce(&Path, &Path) -> io::Result<()>,
{
    let temporary = write_temporary(path, contents)?;
    let result = (|| -> Result<()> {
        replace(&temporary, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

fn atomic_write_new(path: &Path, contents: &str) -> Result<()> {
    let temporary = write_temporary(path, contents)?;
    let result = install_new_file(&temporary, path).map_err(|error| {
        if error.kind() == io::ErrorKind::AlreadyExists {
            MemoError::Conflict(format!("target file {} already exists", path.display()))
        } else {
            MemoError::Io(error)
        }
    });
    let _ = fs::remove_file(&temporary);
    result
}

#[cfg(not(windows))]
fn install_new_file(source: &Path, destination: &Path) -> io::Result<()> {
    fs::hard_link(source, destination)
}

#[cfg(windows)]
fn install_new_file(source: &Path, destination: &Path) -> io::Result<()> {
    move_file(source, destination, false)
}

#[cfg(not(windows))]
fn replace_file(source: &Path, destination: &Path) -> io::Result<()> {
    fs::rename(source, destination)
}

#[cfg(windows)]
fn replace_file(source: &Path, destination: &Path) -> io::Result<()> {
    move_file(source, destination, true)
}

#[cfg(windows)]
fn move_file(source: &Path, destination: &Path, replace: bool) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH};

    let source: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
    let destination: Vec<u16> = destination.as_os_str().encode_wide().chain(Some(0)).collect();
    let flags = MOVEFILE_WRITE_THROUGH | if replace { MOVEFILE_REPLACE_EXISTING } else { 0 };
    let success = unsafe { MoveFileExW(source.as_ptr(), destination.as_ptr(), flags) };
    if success == 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_replace_keeps_old_file_when_replace_fails() {
        let root = std::env::temp_dir().join(format!(
            "memopaws-rename-rollback-{}",
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("Memo_1.md");
        fs::write(&path, "original").unwrap();

        let result = atomic_write_replace_with(&path, "replacement", |_, _| {
            Err(io::Error::new(io::ErrorKind::Other, "injected replace failure"))
        });

        assert!(result.is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "original");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn update_memo_snapshots_the_previous_content() {
        let root = std::env::temp_dir().join(format!(
            "memopaws-revision-hook-{}",
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        let memo = create_memo(&root, Memo { id: 9, time: "t0".into(), created: "t0".into(), modified: "t0".into(), title: "Doc".into(), content: "first".into(), tags: vec![], file: None }).unwrap();

        let mut changed = memo.clone();
        changed.content = "second".into();
        changed.modified = "t1".into();
        update_memo(&root, changed).unwrap();
        let revisions = crate::revisions::list_revisions(&root, 9).unwrap();
        assert_eq!(revisions.len(), 1);
        assert_eq!(revisions[0].content, "first");
        // The revision time is when it was replaced (the save time), so the
        // panel reads "content that was live until t1".
        assert_eq!(revisions[0].time, "t1");

        // A no-op save (identical content) must not accumulate entries.
        let mut same = read_memo(&root, 9).unwrap();
        same.modified = "t2".into();
        update_memo(&root, same).unwrap();
        assert_eq!(crate::revisions::list_revisions(&root, 9).unwrap().len(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn workspace_metadata_defaults_and_batch_tags_use_latest_saved_content() {
        let root = std::env::temp_dir().join(format!("memopaws-workspace-{}", SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()));
        fs::create_dir_all(&root).unwrap();
        let memo = create_memo(&root, Memo { id: 41, title: "Note".into(), content: "latest body".into(), ..Memo::default() }).unwrap();
        assert_eq!(workspace_flags(&root, 41).unwrap(), (false, false));
        set_workspace_flag(&root, 41, "pinned", true).unwrap();
        let mut newer = memo.clone(); newer.content = "saved latest body".into(); update_memo(&root, newer).unwrap();
        let result = batch_update_tags(&root, &[41, 999, 41], &["work".into()], &[]).unwrap();
        assert_eq!(result.updated, 1);
        assert_eq!(result.failed.len(), 1);
        assert_eq!(result.failed[0].0, 999);
        assert_eq!(read_memo(&root, 41).unwrap().content, "saved latest body");
        assert_eq!(read_memo(&root, 41).unwrap().tags, vec!["work"]);
        set_workspace_flag(&root, 41, "archived", true).unwrap();
        assert_eq!(workspace_flags(&root, 41).unwrap(), (true, true));
        assert_eq!(read_memo(&root, 41).unwrap().id, memo.id);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn deleting_memo_removes_its_workspace_metadata() {
        let root = std::env::temp_dir().join(format!(
            "memopaws-workspace-delete-{}",
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        create_memo(&root, Memo { id: 41, title: "Note".into(), ..Memo::default() }).unwrap();
        set_workspace_flag(&root, 41, "pinned", true).unwrap();
        set_workspace_flag(&root, 41, "archived", true).unwrap();
        delete_memo(&root, 41).unwrap();

        assert_eq!(workspace_flags(&root, 41).unwrap(), (false, false));
        assert!(!serde_json::from_slice::<serde_json::Value>(&fs::read(workspace_metadata_path(&root)).unwrap())
            .unwrap()["pinned"].as_array().unwrap().iter().any(|id| id == 41));
        assert!(!serde_json::from_slice::<serde_json::Value>(&fs::read(workspace_metadata_path(&root)).unwrap())
            .unwrap()["archived"].as_array().unwrap().iter().any(|id| id == 41));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn setting_workspace_flag_for_missing_memo_does_not_change_metadata() {
        let root = std::env::temp_dir().join(format!(
            "memopaws-workspace-missing-{}",
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        create_memo(&root, Memo { id: 41, title: "Note".into(), ..Memo::default() }).unwrap();
        set_workspace_flag(&root, 41, "pinned", true).unwrap();
        let before = fs::read(workspace_metadata_path(&root)).unwrap();

        assert!(set_workspace_flag(&root, 999, "archived", true).is_err());
        assert_eq!(fs::read(workspace_metadata_path(&root)).unwrap(), before);
        assert_eq!(workspace_flags_snapshot(&root).unwrap().get(&999), None);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn corrupt_workspace_metadata_is_not_overwritten() {
        let root = std::env::temp_dir().join(format!("memopaws-workspace-corrupt-{}", SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()));
        fs::create_dir_all(&root).unwrap();
        let path = workspace_metadata_path(&root);
        fs::write(&path, b"not-json").unwrap();
        assert!(set_workspace_flag(&root, 7, "pinned", true).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"not-json");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn concurrent_workspace_writers_preserve_each_others_flags() {
        let root = std::env::temp_dir().join(format!("memopaws-workspace-concurrent-{}", SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()));
        fs::create_dir_all(&root).unwrap();
        for id in 0..8 {
            create_memo(&root, Memo { id, title: format!("Note {id}"), ..Memo::default() }).unwrap();
        }
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(8));
        let threads: Vec<_> = (0..8).map(|id| {
            let root = root.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait();
                set_workspace_flag(&root, id, "pinned", true).unwrap();
                set_workspace_flag(&root, id, "archived", true).unwrap();
            })
        }).collect();
        for thread in threads { thread.join().unwrap(); }
        for id in 0..8 { assert_eq!(workspace_flags(&root, id).unwrap(), (true, true)); }
        set_workspace_flag(&root, 0, "archived", false).unwrap();
        assert_eq!(workspace_flags(&root, 0).unwrap(), (true, false));
        fs::write(workspace_metadata_path(&root), r#"{"pinned":[0]}"#).unwrap();
        assert_eq!(workspace_flags(&root, 0).unwrap(), (true, false));
        fs::remove_dir_all(root).unwrap();
    }
}
