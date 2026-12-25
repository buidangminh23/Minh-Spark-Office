use crate::app::App;
use crate::desk::{choice_field, text_field, Deed, Form};
use crate::FormField;
use office_doc::{Document, Guard};

const MODES: [(&str, Guard); 3] = [("Chỉ xem", Guard::ReadOnly), ("Chỉ sửa khi có theo dõi thay đổi", Guard::Tracked), ("Chỉ bình luận", Guard::Comments)];

fn secret(label: &str) -> FormField {
    FormField { secret: true, ..text_field(label, "") }
}

fn told(guard: Guard) -> &'static str {
    match guard {
        Guard::Tracked => "Mọi chỉnh sửa đều được theo dõi",
        Guard::Comments => "Tài liệu chỉ cho bình luận",
        _ => "Tài liệu chỉ cho xem",
    }
}

fn new_password(app: &App, fields: &[FormField]) -> Result<String, String> {
    let (first, second) = (fields[0].value.as_str(), fields[1].value.as_str());
    if first.is_empty() {
        return Err(app.text.t("Hãy nhập mật khẩu"));
    }
    if first == second { Ok(first.to_owned()) } else { Err(app.text.t("Hai mật khẩu không khớp")) }
}

impl App {
    pub(super) fn ask_to_protect(&self) {
        let modes = MODES.iter().map(|mode| self.text.t(mode.0).into()).collect();
        self.ask_form(Form {
            title: "Hạn chế chỉnh sửa".into(),
            text: String::new(),
            agree: "Bắt đầu hạn chế",
            fields: vec![choice_field("Cho phép người khác", modes), secret("Mật khẩu"), secret("Nhập lại mật khẩu")],
            submit: Box::new(|app, fields| {
                let password = new_password(app, &fields[1..])?;
                let guard = MODES[usize::try_from(fields[0].picked).unwrap_or_default().min(MODES.len() - 1)].1;
                Ok(Box::new(move |app| {
                    app.change_doc(|document| document.protect(guard, &password));
                    app.tell(&app.text.t(told(guard)));
                }))
            }),
        });
    }

    pub(super) fn toggle_protection(&self) {
        let guard = self.with_writing(|writing| writing.document.guard());
        if guard == Some(Guard::Open) { self.ask_to_protect() } else { self.ask_to_unprotect() }
    }

    fn ask_known_password(&self, (title, label, agree): (&'static str, &'static str, &'static str), open: fn(&mut Document, &str) -> bool, done: &'static str) {
        self.ask_form(Form {
            title: title.into(),
            text: String::new(),
            agree,
            fields: vec![secret(label)],
            submit: Box::new(move |app, fields| {
                let right = app.with_writing(|writing| open(&mut writing.document, &fields[0].value)).unwrap_or_default();
                if !right {
                    return Err(app.text.t("Mật khẩu không đúng"));
                }
                let deed: Deed = Box::new(move |app| {
                    app.touched();
                    app.tell(&app.text.t(done));
                });
                Ok(deed)
            }),
        });
    }

    pub(super) fn ask_to_unprotect(&self) {
        self.ask_known_password(("Bỏ hạn chế", "Mật khẩu để bỏ hạn chế", "Bỏ hạn chế"), Document::unprotect, "Đã bỏ hạn chế chỉnh sửa");
    }

    pub(super) fn ask_to_unlock_tracking(&self) {
        self.ask_known_password(("Mở khoá theo dõi", "Mật khẩu", "Mở khoá"), Document::unlock_tracking, "Đã mở khoá theo dõi");
    }

    pub(super) fn ask_to_lock_tracking(&self) {
        self.ask_form(Form {
            title: "Khoá theo dõi thay đổi".into(),
            text: "Không ai tắt được Theo dõi thay đổi nếu không có mật khẩu.".into(),
            agree: "Khoá",
            fields: vec![secret("Mật khẩu"), secret("Nhập lại mật khẩu")],
            submit: Box::new(|app, fields| {
                let password = new_password(app, fields)?;
                Ok(Box::new(move |app| {
                    app.change_doc(|document| document.lock_tracking(&password));
                    app.tell(&app.text.t("Đã khoá theo dõi thay đổi"));
                }))
            }),
        });
    }
}
