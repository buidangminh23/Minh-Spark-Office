use super::files::{self, PIXEL};
use super::page::Page;
use super::pictures::Picture;
use super::place::Place;
use super::shapes::{preset, Drawn};
use super::timing::Player;
use crate::js::{self, Lookup, Object};

const MEDIA: &str = "http://schemas.microsoft.com/office/2007/relationships/media";
const EXTENSION: &str = "{DAA4B4D4-6D71-4841-9C94-3DE7FCFB9230}";
const ACTION: &str = "<a:hlinkClick r:id=\"\" action=\"ppaction://media\"/>";
const PLAIN_POSTERS: [&str; 3] = ["png", "jpg", "gif"];

fn trim(data: &Object) -> String {
    let millis = |name: &str| js::round(data.float(name).unwrap_or(0.0).max(0.0) * 1000.0);
    let side = |name: &str, value: f64| if value > 0.0 { format!(" {name}=\"{value}\"") } else { String::new() };
    let sides = side("st", millis("trimStart")) + &side("end", millis("trimTail"));
    if sides.is_empty() { String::new() } else { format!("<p14:trim{sides}/>") }
}

impl<'a> Page<'a> {
    pub fn video(&mut self, element: &'a Object, place: Place) -> Drawn {
        let data = element.part("videoData");
        let url = data.and_then(|data| data.text("url")).unwrap_or_default();
        let played = data.and_then(|data| self.player(element, place, ("video", data)));
        played.unwrap_or_else(|| self.online_video(element, place, url))
    }

    pub fn audio(&mut self, element: &'a Object, place: Place) -> Option<Drawn> {
        let data = element.part("audioData")?;
        let part = |name: &str| data.text(name).unwrap_or_default();
        Some(self.player(element, place, ("audio", data)).unwrap_or_else(|| self.online_audio(element, place, [part("url"), part("name")])))
    }

    fn player(&mut self, element: &Object, place: Place, (family, data): (&'static str, &'a Object)) -> Option<Drawn> {
        let media = files::decode(data.text("url")?).filter(|media| media.family == family)?;
        let target = self.deck.files.borrow_mut().media(media.extension, media.bytes);
        let link = self.relate(family, &target);
        let embed = self.rels.add(MEDIA, &target);
        let poster = data.filled("poster").and_then(files::decode).filter(|poster| PLAIN_POSTERS.contains(&poster.extension));
        let (extension, bytes) = poster.map_or(("png", PIXEL.to_vec()), |poster| (poster.extension, poster.bytes));
        let picture = self.deck.files.borrow_mut().media(extension, bytes);
        let shown = self.relate("image", &picture);
        let picture = Picture {
            identity: self.identity(&without_link(element), Some(ACTION.to_owned())),
            properties: format!("<a:{family}File r:link=\"{link}\"/><p:extLst><p:ext uri=\"{EXTENSION}\"><p14:media xmlns:p14=\"http://schemas.microsoft.com/office/powerpoint/2010/main\" r:embed=\"{embed}\">{}</p14:media></p:ext></p:extLst>", trim(data)),
            blip: format!("<a:blip r:embed=\"{shown}\"/>"),
            sides: [0.0; 4],
            geometry: preset("rect"),
            effects: String::new(),
        };
        self.players.push(Player { kind: family, shape: self.latest_id(), data });
        let place = place.upright();
        Some(Drawn { xml: picture.xml(&place), bounds: place.bounds(), groupable: false })
    }
}

fn without_link(element: &Object) -> Object {
    ["id", "name", "altText", "alt", "hidden"].iter().filter_map(|name| Some(((*name).to_owned(), element.get(*name)?.clone()))).collect()
}
