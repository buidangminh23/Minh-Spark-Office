use super::render::{opened_deck, painted_slide, recorded, told};
use office_paint::Fonts;
use office_slide::{data_url, print_slide, slide_size, Document, Painter, Pictures};

const SAFE_LINKS: [&str; 4] = ["https://", "http://", "mailto:", "tel:"];
const POLICY: &str = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
const STYLE: &str = "html,body{margin:0;height:100%;background:#000;font-family:system-ui,sans-serif}main{height:100%;display:grid;place-items:center;overflow:hidden}section{position:relative;width:min(100vw,calc(100vh*var(--ratio)));aspect-ratio:var(--ratio);background:#fff}section[hidden]{display:none}img{display:block;width:100%;height:100%}a{position:absolute}a:focus-visible,button:focus-visible{outline:2px solid #60a5fa}.words{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:pre-wrap}nav{position:fixed;bottom:16px;left:50%;transform:translateX(-50%);display:flex;gap:12px;align-items:center;padding:6px 12px;border-radius:10px;background:#0f172ad9;color:#fff;opacity:0;transition:opacity .2s}nav:hover,nav:focus-within{opacity:1}button{font:inherit;color:inherit;background:none;border:0;padding:8px;cursor:pointer}@media(hover:none){nav{opacity:1}}@media print{main{display:block;height:auto}section,section[hidden]{display:block;width:100%;break-after:page}nav{display:none}}";
const SCRIPT: &str = "const pages=[...document.querySelectorAll('section')];const place=document.querySelector('output');let now=0;function show(to){now=Math.max(0,Math.min(pages.length-1,to));pages.forEach((page,index)=>{page.hidden=index!==now});place.textContent=`${now+1} / ${pages.length}`}const steps={ArrowRight:1,ArrowDown:1,PageDown:1,' ':1,Enter:1,ArrowLeft:-1,ArrowUp:-1,PageUp:-1,Backspace:-1};document.addEventListener('keydown',event=>{if(event.target.closest('a,button')&&(event.key==='Enter'||event.key===' '))return;if(event.key==='Home'||event.key==='End'){event.preventDefault();show(event.key==='Home'?0:pages.length-1)}else if(steps[event.key]){event.preventDefault();show(now+steps[event.key])}});document.querySelector('main').addEventListener('click',event=>{if(!event.target.closest('a'))show(now+1)});document.getElementById('back').addEventListener('click',()=>show(now-1));document.getElementById('next').addEventListener('click',()=>show(now+1));show(0);";
const WHOLE: f32 = 100.0;

pub(super) struct WebWords {
    pub language: &'static str,
    pub back: String,
    pub next: String,
}

fn escaped(text: &str) -> String {
    let mut safe = String::with_capacity(text.len());
    for letter in text.chars() {
        match letter {
            '&' => safe.push_str("&amp;"),
            '<' => safe.push_str("&lt;"),
            '>' => safe.push_str("&gt;"),
            '"' => safe.push_str("&quot;"),
            '\'' => safe.push_str("&#39;"),
            _ => safe.push(letter),
        }
    }
    safe
}

fn is_safe_link(address: &str) -> bool {
    SAFE_LINKS.iter().any(|scheme| address.get(..scheme.len()).is_some_and(|start| start.eq_ignore_ascii_case(scheme)))
}

struct Studio<'a> {
    document: &'a Document,
    fonts: Fonts,
    pictures: Pictures,
}

impl Studio<'_> {
    fn links(&mut self, index: usize) -> Result<String, String> {
        let size = slide_size(self.document);
        let tape = recorded(size, |surface| print_slide(&mut Painter { document: self.document, fonts: &mut self.fonts, pictures: &mut self.pictures, surface }, index).map_err(told))?;
        let link = |(area, address): &(office_paint::Rect, String)| {
            let (left, top, width, height) = (area.x / size.0 * WHOLE, area.y / size.1 * WHOLE, area.width / size.0 * WHOLE, area.height / size.1 * WHOLE);
            let address = escaped(address);
            format!(r#"<a href="{address}" aria-label="{address}" target="_blank" rel="noopener noreferrer" style="left:{left:.3}%;top:{top:.3}%;width:{width:.3}%;height:{height:.3}%"></a>"#)
        };
        Ok(tape.links.iter().filter(|(_, address)| is_safe_link(address)).map(link).collect())
    }

    fn section(&mut self, index: usize) -> Result<String, String> {
        let picture = data_url("image/png", &painted_slide((self.document, &mut self.fonts, &mut self.pictures), index)?);
        let words: Vec<String> = self.document.slide(index).map_err(told)?.elements.iter().map(|element| element.text().trim().to_owned()).filter(|text| !text.is_empty()).collect();
        Ok(format!(r#"<section><img alt="" src="{picture}"><div class="words">{}</div>{}</section>"#, escaped(&words.join("\n")), self.links(index)?))
    }
}

pub(super) fn web_show(content: &[u8], title: &str, words: &WebWords) -> Result<Vec<u8>, String> {
    let document = opened_deck(content)?;
    let (wide, high) = slide_size(&document);
    let mut studio = Studio { document: &document, fonts: Fonts::new(), pictures: Pictures::default() };
    let shown = (0..document.slide_count()).filter(|index| !document.is_slide_hidden(*index));
    let sections = shown.map(|index| studio.section(index)).collect::<Result<String, _>>()?;
    let WebWords { language, back, next } = words;
    let (title, back, next) = (escaped(title), escaped(back), escaped(next));
    let head = format!(r#"<!DOCTYPE html><html lang="{language}" style="--ratio:{wide}/{high}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="{POLICY}"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title><style>{STYLE}</style></head>"#);
    let bar = format!(r#"<nav><button id="back" type="button">‹ {back}</button><output></output><button id="next" type="button">{next} ›</button></nav>"#);
    Ok(format!("{head}<body><main>{sections}</main>{bar}<script>{SCRIPT}</script></body></html>").into_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const ATTACK: &str = "</div><script>alert(1)</script>";

    fn page(link: &str) -> String {
        let text = json!({ "id": "t", "type": "text", "x": 10, "y": 10, "width": 50, "height": 20, "text": ATTACK, "link": { "kind": "url", "url": link, "trigger": "click" } });
        let slide = |id: &str, hidden: bool| json!({ "id": id, "layout": "blank", "hidden": hidden, "background": { "type": "solid", "value": "#FFFFFF" }, "elements": [text] });
        let deck = json!({ "kind": "slide", "presentation": { "aspectRatio": "16:9", "themeId": "office-classic", "slides": [slide("a", false), slide("b", true), slide("c", false)] } });
        let words = WebWords { language: "vi", back: "Trước".into(), next: "Sau".into() };
        String::from_utf8(web_show(&serde_json::to_vec(&deck).unwrap(), "\"><img src=x onerror=alert(1)>", &words).unwrap()).unwrap()
    }

    #[test]
    fn a_web_show_holds_every_visible_slide_and_needs_no_network() {
        let page = page("https://example.com/?a=1&b=2");
        assert_eq!((page.matches("<section>").count(), page.matches("src=\"data:image/png;base64,").count()), (2, 2));
        assert!(!page.contains("<link") && !page.contains("<script src") && !page.contains("url("));
        assert!(page.contains(r#"href="https://example.com/?a=1&amp;b=2""#), "links stay");
    }

    #[test]
    fn a_deck_cannot_bring_its_own_script() {
        let page = page("javascript:alert(1)");
        assert_eq!(page.matches("<script>").count(), 1);
        assert!(page.contains("&lt;script&gt;alert(1)&lt;/script&gt;"));
        assert!(!page.contains("<img src=x") && !page.contains("javascript:") && !page.contains("<a "));
    }
}
