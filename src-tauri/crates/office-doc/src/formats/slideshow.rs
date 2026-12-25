use super::outline::{topics, Piecewise, Topic};
use super::story::Story;
use super::xml::escaped;
use crate::clip::text_of;

const LINES: usize = 8;
const STYLE: &str = "body{margin:0;background:#0f172a;font-family:Segoe UI,Arial,sans-serif}section{display:none;box-sizing:border-box;width:100vw;height:100vh;padding:8vh 10vw;background:linear-gradient(135deg,#ffffff,#eef2fb);color:#1e2430}section.active{display:block}h1{font-size:5vh;color:#2b579a;margin:0 0 4vh}li{font-size:3vh;line-height:1.5;margin-bottom:1.5vh}img{max-width:100%;max-height:64vh}footer{position:absolute;bottom:4vh;right:6vw;color:#798394;font-size:2vh}";
const SCRIPT: &str = "const slides=[...document.querySelectorAll('section')];let at=0;const show=(next)=>{slides[at].classList.remove('active');at=Math.max(0,Math.min(slides.length-1,next));slides[at].classList.add('active')};addEventListener('keydown',(event)=>{if(['ArrowRight','ArrowDown','PageDown',' '].includes(event.key))show(at+1);if(['ArrowLeft','ArrowUp','PageUp'].includes(event.key))show(at-1)});addEventListener('click',()=>show(at+1));";

enum Shown {
    Line(String),
    Picture(String),
}

fn shown(topic: &Topic) -> Vec<Shown> {
    let mut made = Vec::new();
    for piece in &topic.pieces {
        match piece {
            Piecewise::Lines(lines) => made.extend(lines.iter().map(|line| {
                let words = line.words.text.replace(crate::inline::OBJECT, "").replace('\n', " ");
                let lead = line.lead.trim_start_matches('\u{2022}').trim();
                Shown::Line(format!("{lead} {}", words.trim()).trim().to_owned())
            })),
            Piecewise::Table(table) => made.extend(table.children().iter().map(|row| Shown::Line(row.children().iter().map(|cell| text_of(cell.children(), " ")).collect::<Vec<_>>().join(" | ")))),
            Piecewise::Picture(picture) => made.extend(picture.source().map(|source| Shown::Picture(format!("<img src=\"{}\" alt=\"{}\">", escaped(source), escaped(&super::photos::alt(picture)))))),
        }
    }
    made
}

fn bodies(topic: &Topic) -> Vec<String> {
    let mut slides: Vec<String> = Vec::new();
    let mut lines: Vec<String> = Vec::new();
    let close = |lines: &mut Vec<String>, slides: &mut Vec<String>| {
        if !lines.is_empty() {
            slides.push(format!("<ul>{}</ul>", std::mem::take(lines).concat()));
        }
    };
    for piece in shown(topic) {
        match piece {
            Shown::Line(words) => lines.push(format!("<li>{}</li>", escaped(&words))),
            Shown::Picture(picture) => {
                close(&mut lines, &mut slides);
                slides.push(picture);
            }
        }
        if lines.len() == LINES {
            close(&mut lines, &mut slides);
        }
    }
    close(&mut lines, &mut slides);
    if slides.is_empty() { vec![String::new()] } else { slides }
}

pub(super) fn slideshow(story: &Story) -> String {
    let topics = topics(story);
    let slides: Vec<(&str, String)> = topics.iter().flat_map(|topic| bodies(topic).into_iter().map(|body| (topic.title.as_str(), body))).collect();
    let total = slides.len();
    let sections: String = slides.iter().zip(1..).map(|((title, body), number)| {
        let class = if number == 1 { " class=\"active\"" } else { "" };
        format!("<section{class}><h1>{}</h1>{body}<footer>{number} / {total}</footer></section>", escaped(title))
    }).collect();
    format!("<!DOCTYPE html><html lang=\"vi\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>{}</title><style>{STYLE}</style></head><body>{sections}<script>{SCRIPT}</script></body></html>", escaped(story.title))
}
