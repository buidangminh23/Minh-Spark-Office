use super::*;
use i_slint_backend_testing::{AccessibleRole, ElementHandle};
use office_core::{now_ms, CoreConfig, Endpoints, FirebaseConfig, Scope, WebChore};
use slint::Model;
use std::cell::RefCell;

fn sample_core(folder: &std::path::Path) -> Core {
    let firebase = FirebaseConfig { api_key: "test".to_owned(), project_id: "test".to_owned() };
    let core = Core::open(CoreConfig { data_dir: folder.to_owned(), firebase, endpoints: Endpoints::default() }).unwrap();
    for file in sample::files(now_ms()) {
        core.save_file(&Scope::Drafts, file, Some(b"{}")).unwrap();
    }
    core
}

fn press(app: &App, label: &str) {
    ElementHandle::find_by_accessible_label(&app.home, label)
        .find(|element| element.accessible_role() == Some(AccessibleRole::Button))
        .unwrap_or_else(|| panic!("no button labelled {label}"))
        .invoke_accessible_default_action();
}

fn names(app: &App) -> Vec<String> {
    app.home.get_files().iter().map(|file| file.name.to_string()).collect()
}

fn toasts(app: &App) -> Vec<String> {
    app.shell().get_toasts().iter().map(|toast| toast.text.to_string()).collect()
}

fn find(app: &App, query: &str) -> i32 {
    app.home.set_query(query.into());
    app.home.invoke_refresh();
    app.home.get_files().row_data(0).unwrap().id
}

#[test]
fn buttons_change_the_real_library() {
    i_slint_backend_testing::init_no_event_loop();
    let folder = tempfile::tempdir().unwrap();
    let requests = Rc::new(RefCell::new(Vec::new()));
    let sent = requests.clone();
    let launch: Launch = Box::new(move |request| {
        sent.borrow_mut().extend(request);
        Ok(())
    });
    let core = sample_core(folder.path());
    let app = build(Options { core: core.clone(), preferences: Preferences::default(), version: "1".to_owned(), launch, recovery: Recovery::default(), files: Vec::new(), auto_save_changed: Box::new(|_| {}), shown: Box::new(|| {}) }, false).unwrap();
    app.home.show().unwrap();
    assert_eq!(names(&app).len(), 197);

    press(&app, "Được gắn sao");
    let starred = names(&app).len();
    press(&app, "Bỏ gắn sao");
    assert_eq!(names(&app).len(), starred - 1);
    assert_eq!(toasts(&app), ["Đã bỏ gắn sao"]);

    press(&app, "Tất cả tệp");
    press(&app, "Thao tác");
    press(&app, "Chuyển vào thùng rác");
    assert_eq!(app.home.get_trash_count(), 4);

    let row = find(&app, "hop dong");
    app.home.invoke_rename(row);
    app.shell().set_new_name("  Hợp đồng mới ".into());
    press(&app, "Lưu tên");
    assert_eq!(names(&app), ["Hợp đồng mới"]);
    app.home.invoke_duplicate(row);
    assert_eq!(names(&app).len(), 2);
    assert!(names(&app).contains(&"Bản sao của Hợp đồng mới".to_owned()));

    app.home.invoke_trash(row);
    app.home.set_query("".into());
    press(&app, "Thùng rác");
    app.home.invoke_remove(row);
    assert!(app.shell().get_target_name().contains("\"Hợp đồng mới\""));
    press(&app, "Hủy");
    assert_eq!(app.home.get_trash_count(), 5);
    app.home.invoke_remove(row);
    press(&app, "Xóa");
    assert_eq!(app.home.get_trash_count(), 4);
    let chores: Vec<WebChore> = core.web_chores().unwrap().into_iter().map(|(_, chore)| chore).collect();
    assert!(matches!(&chores[..], [WebChore::CopySource { from, .. }, WebChore::RemoveSource { id }] if from == id));

    let row = find(&app, "bang luong");
    app.home.invoke_open(row);
    assert!(requests.borrow()[0].starts_with("open:sample-"));
    assert_eq!(app.shell().get_dialog(), Dialog::Opening);
    app.home.invoke_open(row);
    assert_eq!(requests.borrow().len(), 1);
    app.opening_failed();
    assert_eq!(app.shell().get_dialog(), Dialog::None);
}
