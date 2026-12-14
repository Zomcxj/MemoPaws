use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::storage::MemoError;

/// Per-memo revision history: the previous content is snapshotted before every
/// content-changing update, newest first, capped so a chatty memo cannot grow
/// the store without bounds.
pub const REVISIONS_MAX: usize = 10;

/// Atomic counter backing unique revision IDs within this process. A second of
/// wall-clock time is not unique enough (two snapshots in the same second must
/// stay individually addressable), so combine nanosecond precision with a
/// per-process sequence that covers the (rare) same-nanos case.
static ID_SEQUENCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn next_revision_id() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_nanos() as u64)
        .unwrap_or(0);
    let sequence = ID_SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("rev-{nanos:x}-{sequence}")
}

/// Deterministic stable ID for legacy revisions (stored before the `id` field
/// existed). Derived from memo id, the stored time string, the entry's original
/// index and the content, so re-reading never changes the value or the order.
fn legacy_revision_id(memo_id: i64, time: &str, index: usize, content: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    memo_id.hash(&mut hasher);
    time.hash(&mut hasher);
    index.hash(&mut hasher);
    content.hash(&mut hasher);
    format!("legacy-{:016x}", hasher.finish())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Revision {
    #[serde(default)]
    pub id: String,
    pub time: String,
    pub content: String,
}

fn revisions_file(memo_dir: &Path, id: i64) -> PathBuf {
    memo_dir.join("revisions").join(format!("{id}.json"))
}

// Stored inside the memo directory as JSON (list_memos only reads top-level .md
// files, so the subfolder is invisible to the memo list and travels with data
// migrations).
pub fn list_revisions(memo_dir: &Path, id: i64) -> Result<Vec<Revision>, MemoError> {
    let text = match fs::read_to_string(revisions_file(memo_dir, id)) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.into()),
    };
    // Migration: legacy stores have no `id`. Assign a deterministic stable ID so
    // every read yields the same value (no re-keying churn) and same-timestamp
    // entries keep distinct identities. Entries that already carry an `id` are
    // kept as-is; migration is deterministic and only rewrites when something changed.
    #[derive(Deserialize)]
    struct RawRevision {
        #[serde(default)]
        id: String,
        time: String,
        content: String,
    }
    let raw: Vec<RawRevision> = serde_json::from_str(&text)
        .map_err(|_| MemoError::InvalidData(format!("corrupt revision store for memo {id}")))?;
    let mut revisions: Vec<Revision> = Vec::with_capacity(raw.len());
    let mut migrated = false;
    for (index, entry) in raw.iter().enumerate() {
        if entry.id.is_empty() {
            revisions.push(Revision {
                id: legacy_revision_id(id, &entry.time, index, &entry.content),
                time: entry.time.clone(),
                content: entry.content.clone(),
            });
            migrated = true;
        } else {
            revisions.push(Revision {
                id: entry.id.clone(),
                time: entry.time.clone(),
                content: entry.content.clone(),
            });
        }
    }
    if migrated {
        write_revisions(memo_dir, id, &revisions)?;
    }
    Ok(revisions)
}

pub fn snapshot_revision(memo_dir: &Path, id: i64, previous_content: &str, time: &str) -> Result<(), MemoError> {
    let mut revisions = list_revisions(memo_dir, id)?;
    // Saving identical content must not accumulate noise entries.
    if revisions.first().map(|revision| revision.content.as_str()) == Some(previous_content) {
        return Ok(());
    }
    revisions.insert(
        0,
        Revision {
            id: next_revision_id(),
            time: time.to_string(),
            content: previous_content.to_string(),
        },
    );
    revisions.truncate(REVISIONS_MAX);
    write_revisions(memo_dir, id, &revisions)
}

pub fn delete_revision(memo_dir: &Path, id: i64, revision_id: &str) -> Result<(), MemoError> {
    let mut revisions = list_revisions(memo_dir, id)?;
    let before = revisions.len();
    revisions.retain(|revision| revision.id != revision_id);
    if revisions.len() == before {
        return Err(MemoError::InvalidData(format!("revision {revision_id} not found")));
    }
    write_revisions(memo_dir, id, &revisions)
}

fn write_revisions(memo_dir: &Path, id: i64, revisions: &[Revision]) -> Result<(), MemoError> {
    let file = revisions_file(memo_dir, id);
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent)?;
    }
    let serialized = serde_json::to_string(revisions)
        .map_err(|_| MemoError::InvalidData("revisions failed to serialize".into()))?;
    crate::storage::atomic_write_replace(&file, &serialized)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "memopaws-revisions-{tag}-{}",
                std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
            ));
            fs::create_dir_all(&path).unwrap();
            TempDir(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn snapshots_are_newest_first_and_capped() {
        let dir = TempDir::new("cap");
        for index in 0..25 {
            snapshot_revision(&dir.0, 1, &format!("content {index}"), &format!("t{index}")).unwrap();
        }
        let revisions = list_revisions(&dir.0, 1).unwrap();
        assert_eq!(revisions.len(), REVISIONS_MAX);
        assert_eq!(revisions[0].content, "content 24");
        assert_eq!(revisions[0].time, "t24");
        assert_eq!(revisions.last().unwrap().content, "content 15");
    }

    #[test]
    fn delete_revision_removes_one_entry_and_rejects_unknown_times() {
        let dir = TempDir::new("delete");
        snapshot_revision(&dir.0, 3, "older", "t1").unwrap();
        snapshot_revision(&dir.0, 3, "newer", "t2").unwrap();
        let first = list_revisions(&dir.0, 3).unwrap();
        delete_revision(&dir.0, 3, &first[1].id).unwrap();
        let revisions = list_revisions(&dir.0, 3).unwrap();
        assert_eq!(revisions.len(), 1);
        assert_eq!(revisions[0].content, "newer");
        assert!(delete_revision(&dir.0, 3, "missing").is_err());
    }

    #[test]
    fn identical_content_does_not_accumulate_entries() {
        let dir = TempDir::new("dedupe");
        snapshot_revision(&dir.0, 2, "same", "t1").unwrap();
        snapshot_revision(&dir.0, 2, "same", "t2").unwrap();
        let revisions = list_revisions(&dir.0, 2).unwrap();
        assert_eq!(revisions.len(), 1);
        assert_eq!(revisions[0].time, "t1");
    }

    #[test]
    fn same_timestamp_revisions_remain_individually_addressable() {
        let dir = TempDir::new("same-time");
        snapshot_revision(&dir.0, 3, "first", "2026-12-14 10:00:00").unwrap();
        snapshot_revision(&dir.0, 3, "second", "2026-12-14 10:00:00").unwrap();
        let revisions = list_revisions(&dir.0, 3).unwrap();
        assert_eq!(revisions.len(), 2);
        assert_ne!(revisions[0].id, revisions[1].id);
        delete_revision(&dir.0, 3, &revisions[0].id).unwrap();
        let remaining = list_revisions(&dir.0, 3).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].content, "first");
    }

    #[test]
    fn missing_store_lists_empty_and_unknown_ids_are_independent() {
        let dir = TempDir::new("missing");
        assert!(list_revisions(&dir.0, 7).unwrap().is_empty());
        snapshot_revision(&dir.0, 8, "kept", "t1").unwrap();
        assert!(list_revisions(&dir.0, 7).unwrap().is_empty());
        assert_eq!(list_revisions(&dir.0, 8).unwrap()[0].content, "kept");
    }
}
