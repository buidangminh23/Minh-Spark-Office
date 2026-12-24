use std::ffi::OsString;

pub const EDITOR: &str = "--editor";
pub const HOME: &str = "--home";
const READY: &str = "--ready=";
const REQUEST: &str = "--request=";
const MAX_REQUESTS: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartIn {
    Automatic,
    Home,
    Editor(Vec<String>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launch {
    pub start: StartIn,
    pub ready: Option<String>,
    pub has_files: bool,
}

impl Launch {
    pub fn from_args(args: impl IntoIterator<Item = OsString>) -> Self {
        let args: Vec<String> = args.into_iter().map(|argument| argument.to_string_lossy().into_owned()).collect();
        let values = |prefix: &'static str| args.iter().filter_map(move |argument| argument.strip_prefix(prefix)).map(str::to_owned);
        let has = |flag: &str| args.iter().any(|argument| argument == flag);
        let start = if has(EDITOR) {
            StartIn::Editor(values(REQUEST).take(MAX_REQUESTS).collect())
        } else if has(HOME) {
            StartIn::Home
        } else {
            StartIn::Automatic
        };
        Self {
            start,
            ready: values(READY).find(|token| office_core::valid_id(token)),
            has_files: args.iter().any(|argument| !argument.is_empty() && !argument.starts_with('-')),
        }
    }
}

pub fn editor_args(requests: &[String]) -> Vec<String> {
    std::iter::once(EDITOR.to_owned()).chain(requests.iter().map(|request| format!("{REQUEST}{request}"))).collect()
}

pub fn ready_arg(token: &str) -> String {
    format!("{READY}{token}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(args: &[&str]) -> Launch {
        Launch::from_args(args.iter().map(OsString::from))
    }

    #[test]
    fn a_handover_survives_the_command_line() {
        let requests = vec!["open:doc-1".to_owned(), "import:/tệp có dấu.docx".to_owned()];
        let mut args = editor_args(&requests);
        args.push(ready_arg("abc-1"));
        let launch = Launch::from_args(args.into_iter().map(OsString::from));
        assert_eq!(launch, Launch { start: StartIn::Editor(requests), ready: Some("abc-1".into()), has_files: false });
    }

    #[test]
    fn a_ready_name_can_not_leave_the_library() {
        assert_eq!(parse(&["--home", "--ready=../../x"]).ready, None);
    }

    #[test]
    fn a_normal_start_only_notices_files() {
        assert!(!parse(&["-psn_0_1"]).has_files);
        assert_eq!(parse(&["/a.docx"]), Launch { start: StartIn::Automatic, ready: None, has_files: true });
    }
}
