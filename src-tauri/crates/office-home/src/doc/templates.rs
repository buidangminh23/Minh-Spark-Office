use super::{Writing, FACTS};
use crate::app::App;
use crate::desk::{Paper, EDIT_FAILED};
use chrono::Local;
use office_doc::format_date;
use serde_json::json;

pub(super) struct Template {
    pub id: &'static str,
    pub name: &'static str,
    html: &'static str,
}

pub(super) const TEMPLATES: [Template; 6] = [
    Template { id: "report", name: "Báo cáo hoạt động", html: include_str!("templates/report.html") },
    Template { id: "official", name: "Công văn hành chính", html: include_str!("templates/official.html") },
    Template { id: "contract", name: "Hợp đồng dịch vụ", html: include_str!("templates/contract.html") },
    Template { id: "minutes", name: "Biên bản cuộc họp", html: include_str!("templates/minutes.html") },
    Template { id: "resume", name: "Sơ yếu lý lịch (CV)", html: include_str!("templates/resume.html") },
    Template { id: "letter", name: "Thư cá nhân", html: include_str!("templates/letter.html") },
];

fn content(template: &Template) -> Vec<u8> {
    let now = Local::now();
    let html = template.html.replace("{long-date}", &format_date("long", &now)).replace("{date}", &now.format("%-d/%-m/%Y").to_string());
    json!({ "kind": "doc", "json": html }).to_string().into_bytes()
}

impl App {
    pub(crate) fn new_doc_from(&self, id: &str) {
        let Some(template) = TEMPLATES.iter().find(|template| template.id == id) else { return };
        match Writing::open(&content(template)) {
            Ok(Some(writing)) => self.add_document(format!("{}{}", self.text.t(template.name), FACTS.ending), Paper::Doc(Box::new(writing))),
            Ok(None) | Err(_) => self.fail(EDIT_FAILED),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_template_opens_here_with_todays_date() {
        for template in &TEMPLATES {
            let content = content(template);
            assert!(!String::from_utf8_lossy(&content).contains("date}"), "{}", template.id);
            assert!(matches!(Writing::open(&content), Ok(Some(_))), "{}", template.id);
        }
    }
}
