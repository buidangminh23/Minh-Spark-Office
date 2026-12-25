use super::save::SAVE_FAILED;
use super::{choice_field, text_field, Form, Paper};
use crate::app::App;
use crate::messages::ACTION_FAILED;
use crate::FormField;
use chrono::{Local, TimeZone};
use office_core::{now_ms, Core, FileKind, FileMeta, Result, Scope, VersionInfo};
use slint::SharedString;

const AUTO_GAP_MS: f64 = 10.0 * 60.0 * 1000.0;
const SECOND_MS: f64 = 1000.0;
const COMPARE: &str = "So sánh phiên bản";
const JOBS: [(&str, Job); 4] = [("Lưu phiên bản mới", Job::Keep), ("Khôi phục", Job::Restore), ("So sánh", Job::Compare), ("Xoá phiên bản", Job::Delete)];

#[derive(Clone, Copy, PartialEq, Eq)]
enum Job {
    Keep,
    Restore,
    Compare,
    Delete,
}

fn clock(pattern: &str, timestamp: f64) -> String {
    Local.timestamp_opt((timestamp / SECOND_MS) as i64, 0).single().map_or_else(String::new, |time| time.format(pattern).to_string())
}

fn row_label(version: &VersionInfo) -> SharedString {
    format!("{} · {}", version.label, clock("%H:%M %-d/%-m/%Y", version.timestamp)).into()
}

pub(super) fn keep_regularly(core: &Core, scope: &Scope, (meta, bytes): (&FileMeta, &[u8])) -> Result<()> {
    if meta.kind != FileKind::Doc {
        return Ok(());
    }
    let latest = core.version_infos(scope, &meta.id)?.first().map_or(meta.created_at, |version| version.timestamp);
    if now_ms() - latest >= AUTO_GAP_MS {
        core.save_version(scope, &meta.id, bytes, Some(&format!("Tự động lưu {}", clock("%H:%M", now_ms()))))?;
    }
    Ok(())
}

impl App {
    fn kept_at(&self) -> Option<(Scope, String)> {
        self.with_tab(|tab| (tab.scope.clone(), tab.meta.id.clone()))
    }

    pub(super) fn show_history(&self) {
        let Some((scope, id)) = self.kept_at() else { return };
        let current = id.clone();
        self.in_background(
            move |core| core.version_infos(&scope, &id),
            move |app, versions| match versions {
                Ok(versions) if *app.desk.current.borrow() == current => app.ask_history(versions),
                Ok(_) => {}
                Err(_) => app.fail(ACTION_FAILED),
            },
        );
    }

    fn ask_history(&self, versions: Vec<VersionInfo>) {
        let jobs = if versions.is_empty() { &JOBS[..1] } else { &JOBS[..] };
        let mut fields = vec![choice_field("Việc cần làm", jobs.iter().map(|job| self.text.t(job.0).into()).collect())];
        if !versions.is_empty() {
            fields.push(choice_field("Phiên bản", versions.iter().map(row_label).collect()));
        }
        fields.push(text_field("Tên phiên bản mới", ""));
        self.ask_form(Form {
            title: "Lịch sử phiên bản".into(),
            text: if versions.is_empty() { self.text.t("Chưa có phiên bản nào.") } else { String::new() },
            agree: "Thực hiện",
            fields,
            submit: Box::new(move |_, fields| {
                let at = |field: &FormField| usize::try_from(field.picked).unwrap_or_default();
                let job = JOBS.get(at(&fields[0])).map_or(Job::Keep, |job| job.1);
                let version = versions.get(at(&fields[1])).cloned();
                let name = fields.last().map(|field| field.value.trim().to_owned()).unwrap_or_default();
                Ok(Box::new(move |app| app.run_history(job, version, name)))
            }),
        });
    }

    fn run_history(&self, job: Job, version: Option<VersionInfo>, name: String) {
        match (job, version) {
            (Job::Keep, _) => self.keep_version(name),
            (Job::Compare, Some(version)) if self.kind() == Some(FileKind::Doc) => self.compare_version(version),
            (Job::Compare, _) => self.offer_web(COMPARE),
            (Job::Restore, Some(version)) => self.bring_back(version),
            (Job::Delete, Some(version)) => self.delete_version(version),
            _ => {}
        }
    }

    fn keep_version(&self, name: String) {
        let Some(((scope, id), Some(Ok(bytes)))) = self.kept_at().map(|place| (place, self.with_tab(|tab| tab.paper.bytes()))) else { return self.fail(SAVE_FAILED) };
        self.in_background(
            move |core| core.save_version(&scope, &id, &bytes, Some(&name)),
            |app, saved| match saved {
                Ok(_) => app.tell(&app.text.t("Đã lưu phiên bản")),
                Err(_) => app.fail(SAVE_FAILED),
            },
        );
    }

    fn delete_version(&self, version: VersionInfo) {
        let Some((scope, id)) = self.kept_at() else { return };
        self.in_background(
            move |core| core.delete_version(&scope, &id, &version.id),
            |app, removed| match removed {
                Ok(()) => app.show_history(),
                Err(_) => app.fail(ACTION_FAILED),
            },
        );
    }

    fn bring_back(&self, version: VersionInfo) {
        let Some(((scope, id), Some(Ok(bytes)))) = self.kept_at().map(|place| (place, self.with_tab(|tab| tab.paper.bytes()))) else { return self.fail(SAVE_FAILED) };
        let (Some(kind), tab, name) = (self.kind(), id.clone(), version.label) else { return };
        let before = format!("Trước khi khôi phục ({})", clock("%H:%M:%S", now_ms()));
        self.in_background(
            move |core| {
                let Some(content) = core.version_content(&scope, &id, &version.id).map_err(|error| error.code().to_owned())? else { return Ok(None) };
                let paper = Paper::open(kind, &content)?;
                if paper.is_some() {
                    core.save_version(&scope, &id, &bytes, Some(&before)).map_err(|error| error.code().to_owned())?;
                }
                Ok(paper)
            },
            move |app, opened: std::result::Result<Option<Paper>, String>| match opened {
                Ok(Some(paper)) => app.put_back(&tab, paper, &name),
                Ok(None) => app.offer_web("Lịch sử phiên bản"),
                Err(error) => {
                    eprintln!("history: {error}");
                    app.fail(ACTION_FAILED);
                }
            },
        );
    }

    fn compare_version(&self, version: VersionInfo) {
        let Some((scope, id)) = self.kept_at() else { return };
        let (asked, name) = (id.clone(), version.label);
        self.in_background(
            move |core| {
                let content = core.version_content(&scope, &id, &version.id).map_err(|error| error.code().to_owned())?.ok_or("the version has no content")?;
                crate::doc::older_text(&content)
            },
            move |app, older: std::result::Result<Option<String>, String>| match older {
                Ok(_) if *app.desk.current.borrow() != asked => {}
                Ok(Some(older)) => app.show_differences(&name, &older),
                Ok(None) => app.offer_web(COMPARE),
                Err(error) => {
                    eprintln!("history: {error}");
                    app.fail(ACTION_FAILED);
                }
            },
        );
    }

    fn put_back(&self, id: &str, mut paper: Paper, name: &str) {
        paper.mark_unsaved();
        self.grid.clip.take();
        match self.with_tab_of(id, |tab| tab.paper.swap(paper)) {
            Some(Ok(())) => {}
            Some(Err(error)) => {
                eprintln!("history: {error}");
                return self.fail(ACTION_FAILED);
            }
            None => return,
        }
        self.touched();
        self.tell(&self.text.fill("Đã khôi phục “{0}”", &[name]));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sheet::tests::bench;
    use crate::Act;

    const HTML: &str = "<p>Bản đầu tiên</p>";

    fn answer(app: &App, picks: [i32; 2], name: &str) {
        use slint::Model;
        for (index, picked) in picks.into_iter().enumerate().take(app.desk.fields.row_count() - 1) {
            let field = app.desk.fields.row_data(index).unwrap();
            app.desk.fields.set_row_data(index, FormField { picked, ..field });
        }
        let last = app.desk.fields.row_count() - 1;
        let field = app.desk.fields.row_data(last).unwrap();
        app.desk.fields.set_row_data(last, FormField { value: name.into(), ..field });
        app.answer(true);
    }

    fn words(app: &App) -> String {
        String::from_utf8(app.with_tab(|tab| tab.paper.bytes()).unwrap().unwrap()).unwrap()
    }

    #[test]
    fn a_kept_version_comes_back_and_the_present_text_is_kept_too() {
        let bench = bench();
        let content = serde_json::to_vec(&serde_json::json!({ "kind": "doc", "json": HTML })).unwrap();
        bench.app.add_document("Thử.docx".into(), Paper::open(FileKind::Doc, &content).unwrap().unwrap());
        let (scope, id) = bench.app.kept_at().unwrap();
        bench.app.act(Act::History, "");
        answer(&bench.app, [0, 0], "Bản gửi duyệt");
        bench.app.with_writing(|writing| writing.document.set_page("header", &"Đã sửa".into()));
        assert!(words(&bench.app).contains("Đã sửa"));
        bench.app.act(Act::History, "");
        answer(&bench.app, [1, 0], "");
        assert!(words(&bench.app).contains("Bản đầu tiên") && !words(&bench.app).contains("Đã sửa"));
        let kept = bench.core.version_infos(&scope, &id).unwrap();
        assert_eq!(kept.len(), 2);
        assert!(kept[0].label.starts_with("Trước khi khôi phục") && kept[1].label == "Bản gửi duyệt");
        let before = String::from_utf8(bench.core.version_content(&scope, &id, &kept[0].id).unwrap().unwrap()).unwrap();
        assert!(before.contains("Đã sửa"));
    }

    #[test]
    fn regular_versions_wait_ten_minutes() {
        let bench = bench();
        let content = serde_json::to_vec(&serde_json::json!({ "kind": "doc", "json": HTML })).unwrap();
        bench.app.add_document("Thử.docx".into(), Paper::open(FileKind::Doc, &content).unwrap().unwrap());
        let (scope, id) = bench.app.kept_at().unwrap();
        let meta = bench.core.list_files(&scope).unwrap().into_iter().find(|file| file.id == id).unwrap();
        keep_regularly(&bench.core, &scope, (&meta, &content)).unwrap();
        assert!(bench.core.version_infos(&scope, &id).unwrap().is_empty());
        let older = FileMeta { created_at: meta.created_at - AUTO_GAP_MS, ..meta };
        keep_regularly(&bench.core, &scope, (&older, &content)).unwrap();
        keep_regularly(&bench.core, &scope, (&older, &content)).unwrap();
        assert_eq!(bench.core.version_infos(&scope, &id).unwrap().len(), 1);
    }
}
