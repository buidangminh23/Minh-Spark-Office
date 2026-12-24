use office_core::{Core, CoreError, FileMeta, Result, Scope, WebChore};
use serde_json::value::{to_raw_value, RawValue};
use std::collections::BTreeMap;

pub fn new_file_id(meta: &FileMeta) -> String {
    format!("{}-{}", meta.kind.as_str(), uuid::Uuid::new_v4())
}

fn unreadable(_: serde_json::Error) -> CoreError {
    CoreError::invalid_data("versions")
}

fn move_versions(json: &[u8], id: &str) -> Result<Vec<u8>> {
    let mut versions: Vec<BTreeMap<&str, Box<RawValue>>> = serde_json::from_slice(json).map_err(unreadable)?;
    let owner = to_raw_value(id).map_err(unreadable)?;
    for version in &mut versions {
        version.insert("fileId", owner.clone());
    }
    serde_json::to_vec(&versions).map_err(unreadable)
}

pub fn copy_into(core: &Core, target: &Scope, drafts: Vec<FileMeta>) -> Result<Vec<(String, FileMeta)>> {
    let mut copies = Vec::with_capacity(drafts.len());
    for draft in drafts {
        let Some(content) = core.load_content(&Scope::Drafts, &draft.id)? else {
            continue;
        };
        let id = new_file_id(&draft);
        let versions = move_versions(&core.list_versions(&Scope::Drafts, &draft.id)?, &id)?;
        let from = draft.id.clone();
        let copy = FileMeta { id: id.clone(), ..draft };
        core.replace_file(target, copy.clone(), Some(&content), &versions)?;
        core.push_web_chore(&WebChore::CopySource { from: from.clone(), to: id })?;
        copies.push((from, copy));
    }
    Ok(copies)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copied_versions_change_owner_and_nothing_else() {
        let moved = move_versions(br#"[{"id":"v1","fileId":"doc-old","content":{"n":1.10,"b":1e2}}]"#, "doc-new").unwrap();
        assert_eq!(String::from_utf8(moved).unwrap(), r#"[{"content":{"n":1.10,"b":1e2},"fileId":"doc-new","id":"v1"}]"#);
        assert_eq!(move_versions(b"[]", "doc-new").unwrap(), b"[]");
        assert!(move_versions(b"{}", "doc-new").is_err());
    }
}
