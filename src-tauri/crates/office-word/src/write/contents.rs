use super::attrs::Attrs;
use super::build::{field, paragraph, pieces, plain_run, run, stale, twips, valued};
use super::frame::Frame;
use super::order::{ordered, PARAGRAPH};
use super::outline::Heading;
use super::sources::entry;
use super::Writer;
use crate::xml::Element;

const STEP: i64 = 360;
const TITLES: [(&str, &str); 5] = [("tableOfContents", "MỤC LỤC"), ("figureList", "DANH MỤC HÌNH, BẢNG"), ("bibliography", "TÀI LIỆU THAM KHẢO"), ("docIndex", "CHỈ MỤC"), ("authorityList", "DANH MỤC VĂN BẢN VIỆN DẪN")];
const EMPTY: &str = "Chưa có đề mục nào";
const DEFAULT_LEVELS: f64 = 3.0;
const LEADERS: [(&str, &str); 3] = [("dashes", "hyphen"), ("underline", "underscore"), ("none", "none")];

struct Line {
    text: String,
    level: usize,
    bold: bool,
}

fn line(text: impl Into<String>, level: usize) -> Line {
    Line { text: text.into(), level, bold: false }
}

fn title_of<'a>(name: &str, attrs: Attrs<'a>) -> Option<&'a str> {
    let known = TITLES.iter().find(|entry| entry.0 == name).map_or("", |entry| entry.1);
    (!attrs.denied("showTitle")).then(|| attrs.get("titleText").as_str().unwrap_or(known))
}

fn written(line: Line) -> Element {
    let look = Element::new("w:pPr").holding_all((line.level > 1).then(|| Element::new("w:ind").with("w:left", (STEP * (line.level as i64 - 1)).to_string())));
    let bold = line.bold.then(|| Element::new("w:rPr").holding(Element::new("w:b")).holding(Element::new("w:bCs")));
    paragraph(look, [run(bold, pieces(&line.text, false))])
}

impl Writer<'_> {
    pub fn listing(&mut self, name: &str, attrs: Attrs<'_>, frame: &Frame) -> Vec<Element> {
        let lines = match name {
            "tableOfContents" => return vec![self.contents(attrs, frame)],
            "figureList" => self.figures(attrs),
            "bibliography" => self.bibliography(attrs),
            "docIndex" => self.index(),
            "authorityList" => self.authorities(attrs),
            _ => return Vec::new(),
        };
        let title = title_of(name, attrs).map(|title| Line { bold: true, ..line(title, 1) });
        title.into_iter().chain(lines).map(written).collect()
    }

    fn figures(&self, attrs: Attrs<'_>) -> Vec<Line> {
        let wanted = attrs.shown("captionKind");
        self.outline.captions.iter().filter(|caption| wanted.is_none_or(|wanted| wanted == caption.0)).map(|caption| line(&caption.1, 1)).collect()
    }

    fn bibliography(&self, attrs: Attrs<'_>) -> Vec<Line> {
        let all = self.page.get("sources").as_array().filter(|_| attrs.flag("all"));
        let used = all.map_or_else(|| self.outline.cited.iter().filter_map(|id| self.source(id)).collect(), |all| all.iter().collect::<Vec<_>>());
        used.into_iter().enumerate().map(|(at, source)| line(entry(Attrs(source), self.page.text("citationStyle"), at + 1), 1)).collect()
    }

    fn index(&self) -> Vec<Line> {
        let mut terms = self.outline.terms.clone();
        terms.sort_by_key(|term| term.to_lowercase());
        let mut last = String::new();
        let mut out = Vec::new();
        for term in terms {
            let (main, sub) = term.split_once(": ").unwrap_or((&term, ""));
            if !sub.is_empty() && main != last {
                out.push(line(main, 1));
            }
            last = main.to_owned();
            out.push(if sub.is_empty() { line(main, 1) } else { line(sub, 2) });
        }
        out
    }

    fn authorities(&self, attrs: Attrs<'_>) -> Vec<Line> {
        let wanted = attrs.shown("category").filter(|category| *category != "all");
        let mut out = Vec::new();
        for (category, entries) in self.outline.authorities.iter().filter(|entry| wanted.is_none_or(|wanted| wanted == entry.0)) {
            out.extend(wanted.is_none().then(|| Line { bold: true, ..line(category, 1) }));
            let mut entries = entries.clone();
            entries.sort_by_key(|entry| entry.to_lowercase());
            out.extend(entries.into_iter().map(|entry| line(entry, 2)));
        }
        out
    }

    fn contents_line(&mut self, heading: &Heading, pages: bool, tabs: &Element) -> (Element, Vec<Element>) {
        let look = ordered("w:pPr", [valued("w:pStyle", self.style_id(&format!("TOC{}", heading.level)))].into_iter().chain(pages.then(|| tabs.clone())), PARAGRAPH);
        let mut link = Element::new("w:hyperlink").with("w:anchor", &heading.name).with("w:history", "1").holding(plain_run(&heading.text));
        if pages {
            link = link.holding(run(None, [Element::new("w:tab")])).holding_all(field(&format!("PAGEREF {} \\h", heading.name), "1", None));
        }
        (look, vec![link])
    }

    fn contents(&mut self, attrs: Attrs<'_>, frame: &Frame) -> Element {
        let levels = attrs.given("levels").unwrap_or(DEFAULT_LEVELS).clamp(1.0, 6.0) as usize;
        let pages = !attrs.denied("showPages");
        let leader = LEADERS.iter().find(|entry| entry.0 == attrs.text("leader")).map_or("dot", |entry| entry.1);
        let tabs = Element::new("w:tabs").holding(valued("w:tab", "right").with("w:leader", leader).with("w:pos", twips(frame.width).to_string()));
        let headings: Vec<Heading> = self.outline.headings.iter().filter(|heading| heading.level <= levels).cloned().collect();
        let mut lines: Vec<(Element, Vec<Element>)> = headings.iter().map(|heading| self.contents_line(heading, pages, &tabs)).collect();
        if lines.is_empty() {
            lines.push((Element::new("w:pPr"), vec![plain_run(EMPTY)]));
        }
        let code = format!("TOC \\o \"1-{levels}\" \\h \\z \\u{}", if pages { "" } else { " \\n" });
        let mut head = stale(field(&code, "", None));
        let end = head.pop();
        head.pop();
        lines[0].1.splice(0..0, head);
        if let Some(last) = lines.last_mut() {
            last.1.extend(end);
        }
        let title = title_of("tableOfContents", attrs).map(|title| paragraph(Element::new("w:pPr").holding(valued("w:pStyle", self.style_id("TOCHeading"))), [plain_run(title)]));
        let kind = Element::new("w:docPartObj").holding(valued("w:docPartGallery", "Table of Contents")).holding(Element::new("w:docPartUnique"));
        let inner = Element::new("w:sdtContent").holding_all(title).holding_all(lines.into_iter().map(|(look, parts)| paragraph(look, parts)));
        Element::new("w:sdt").holding(Element::new("w:sdtPr").holding(kind)).holding(inner)
    }
}
