const SCHEMES: [&str; 4] = ["https://", "http://", "mailto:", "tel:"];

pub fn safe_url(value: &str) -> Option<&str> {
    let lower = value.to_ascii_lowercase();
    let scheme = SCHEMES.iter().find(|scheme| lower.starts_with(**scheme))?;
    let rest = &value[scheme.len()..];
    let web = scheme.starts_with("http");
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let bad_host = host.is_empty() || host.contains([' ', '<', '>', '|', '\\', '^']);
    (!web || !bad_host).then_some(value)
}

#[cfg(test)]
mod tests {
    use super::safe_url;

    #[test]
    fn only_web_mail_and_phone_links_pass() {
        assert!(safe_url("https://example.com/a").is_some());
        assert!(safe_url("MAILTO:a@example.com").is_some());
        for bad in ["javascript:alert(1)", "file:///etc/passwd", "https://", "", "data:text/html,x"] {
            assert!(safe_url(bad).is_none(), "{bad}");
        }
    }
}
