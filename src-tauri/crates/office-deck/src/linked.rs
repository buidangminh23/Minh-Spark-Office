use crate::percent;
use crate::xml::{decode, escape};

const PREFIX: &str = "data:image/svg+xml;charset=utf-8,";
const MARK: &str = "<svg data-linked-picture=\"";
const MAX_LABEL: usize = 60;
const SIZE_LIMITS: std::ops::RangeInclusive<f64> = 8.0..=4000.0;
const FALLBACK_SIZE: [f64; 2] = [240.0, 120.0];

pub fn source(target: &str, alt: &str, size: [f64; 2]) -> String {
    let [width, height] = [0, 1].map(|index| if SIZE_LIMITS.contains(&size[index]) { size[index] } else { FALLBACK_SIZE[index] });
    let label = label(target, alt);
    let (inner_width, inner_height) = (width - 2.0, height - 2.0);
    let svg = format!(
        "{MARK}{}\" xmlns=\"http://www.w3.org/2000/svg\" width=\"{width}\" height=\"{height}\"><rect x=\"1\" y=\"1\" width=\"{inner_width}\" height=\"{inner_height}\" fill=\"#f3f5f9\" stroke=\"#9aa3b2\" stroke-dasharray=\"6 4\"/><text x=\"50%\" y=\"50%\" text-anchor=\"middle\" dominant-baseline=\"middle\" font-family=\"Arial, sans-serif\" font-size=\"13\" fill=\"#586071\">{}</text></svg>",
        percent::encode(target),
        escape(&label)
    );
    format!("{PREFIX}{}", percent::encode(&svg))
}

fn label(target: &str, alt: &str) -> String {
    let path = target.replace('\\', "/");
    let name = path.split(['?', '#']).next().and_then(|path| path.rsplit('/').next()).unwrap_or_default();
    let label = if alt.trim().is_empty() { percent::decode(name) } else { alt.trim().to_owned() };
    label.chars().take(MAX_LABEL).collect()
}

pub fn target(source: &str) -> Option<String> {
    let svg = percent::decode(source.strip_prefix(PREFIX)?);
    let (target, _) = svg.strip_prefix(MARK)?.split_once('"')?;
    Some(percent::decode(&decode(target))).filter(|target| !target.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linked_pictures_keep_their_target() {
        let link = "file:///C:\\ảnh \"1\".png";
        assert_eq!(target(&source(link, "", [100.0, 80.0])).as_deref(), Some(link));
        assert_eq!(target("data:image/png;base64,AA"), None);
    }
}
