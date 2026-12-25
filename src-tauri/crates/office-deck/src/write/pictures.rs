use super::files::{self, PIXEL};
use super::page::Page;
use super::paint;
use super::place::Place;
use super::shapes::{preset, Drawn, Shape};
use super::text::{with_math, Body};
use crate::js::{self, Lookup, Object};
use crate::linked;
use crate::omml;
use crate::xml;

const PERCENT: f64 = 100_000.0;
const MAX_SIDE: f64 = 95.0;
const MAX_CROP: f64 = 0.98;
const NEARLY: f64 = 0.005;
const SVG: &str = "{96DAC541-7B7A-43D3-8B79-37D633B846F1}";
const MASKS: [(&str, &str); 5] = [("circle", "ellipse"), ("rounded", "roundRect"), ("hexagon", "hexagon"), ("star", "star5"), ("diamond", "diamond")];

pub struct Picture {
    pub identity: String,
    pub properties: String,
    pub blip: String,
    pub sides: [f64; 4],
    pub geometry: String,
    pub effects: String,
}

impl Picture {
    pub fn xml(&self, place: &Place) -> String {
        let cut: String = ["l", "t", "r", "b"].iter().zip(self.sides).filter(|(_, side)| *side > 0.0).map(|(name, side)| format!(" {name}=\"{}\"", js::round(side * PERCENT))).collect();
        format!(
            "<p:pic><p:nvPicPr>{}<p:cNvPicPr><a:picLocks noChangeAspect=\"1\"/></p:cNvPicPr><p:nvPr>{}</p:nvPr></p:nvPicPr><p:blipFill>{}<a:srcRect{cut}/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>{}{}{}</p:spPr></p:pic>",
            self.identity,
            self.properties,
            self.blip,
            place.xfrm("a:xfrm"),
            self.geometry,
            self.effects
        )
    }
}

pub fn cropped(crop: Option<&Object>, place: Place) -> Option<(Place, [f64; 4])> {
    let crop = crop?;
    let sides = ["left", "top", "right", "bottom"].map(|name| crop.float(name).unwrap_or(0.0).clamp(0.0, MAX_SIDE) / 100.0);
    let [left, top, right, bottom] = sides;
    if sides.iter().all(|side| *side == 0.0) || left + right >= MAX_CROP || top + bottom >= MAX_CROP {
        return None;
    }
    let (w, h) = (place.w * (1.0 - left - right), place.h * (1.0 - top - bottom));
    let mirror = |flip: bool| if flip { -1.0 } else { 1.0 };
    let dx = (left - right) * place.w * mirror(place.flip_h) / 2.0;
    let dy = (top - bottom) * place.h * mirror(place.flip_v) / 2.0;
    let (sin, cos) = place.rotation.to_radians().sin_cos();
    let moved = Place { x: place.x + dx * cos - dy * sin, y: place.y + dx * sin + dy * cos, ..place };
    Some((moved.centred(w, h), sides))
}

pub fn fitted(element: &Object, bytes: &[u8], place: Place) -> (Place, [f64; 4]) {
    let whole = (place, [0.0; 4]);
    let Some([width, height]) = files::size(bytes).filter(|_| element.text("objectFit") != Some("fill") && place.w > 0.0 && place.h > 0.0) else { return whole };
    let (across, down) = (place.w / width, place.h / height);
    let contain = element.text("objectFit") == Some("contain");
    let scale = if contain { across.min(down) } else { across.max(down) };
    let (w, h) = (width * scale, height * scale);
    if (w - place.w).abs() / place.w < NEARLY && (h - place.h).abs() / place.h < NEARLY {
        return whole;
    }
    if contain {
        return (place.centred(w, h), [0.0; 4]);
    }
    let (side, top) = ((w - place.w) / 2.0 / w, (h - place.h) / 2.0 / h);
    (place, [side, top, side, top])
}

fn fade(opacity: f64) -> String {
    if opacity >= 1.0 { String::new() } else { format!("<a:alphaModFix amt=\"{}\"/>", js::round(opacity * PERCENT)) }
}

impl<'a> Page<'a> {
    pub fn blip(&mut self, url: &str, opacity: f64) -> Option<(String, Vec<u8>)> {
        let data = files::decode(url).filter(|data| data.family == "image")?;
        let mut store = |extension: &str, bytes: &[u8]| {
            let target = self.deck.files.borrow_mut().media(extension, bytes.to_vec());
            self.relate("image", &target)
        };
        let id = store(data.extension, &data.bytes);
        if data.extension != "svg" {
            return Some((format!("<a:blip r:embed=\"{id}\">{}</a:blip>", fade(opacity)), data.bytes));
        }
        let shown = store("png", PIXEL);
        let vector = format!("<a:extLst><a:ext uri=\"{SVG}\"><asvg:svgBlip xmlns:asvg=\"http://schemas.microsoft.com/office/drawing/2016/SVG/main\" r:embed=\"{id}\"/></a:ext></a:extLst>");
        Some((format!("<a:blip r:embed=\"{shown}\">{}{vector}</a:blip>", fade(opacity)), Vec::new()))
    }

    pub fn image(&mut self, element: &'a Object, place: Place) -> Option<Drawn> {
        let source = element.filled("src")?;
        let opacity = paint::opacity(element);
        let (blip, bytes) = match linked::target(source) {
            Some(target) => (format!("<a:blip r:link=\"{}\">{}</a:blip>", self.relate_out("image", &target), fade(opacity)), Vec::new()),
            None => self.blip(source, opacity)?,
        };
        let (place, sides) = cropped(element.part("crop"), place).unwrap_or_else(|| fitted(element, &bytes, place));
        let mask = element.text("imageMask").and_then(|mask| MASKS.iter().find(|(name, _)| *name == mask));
        let picture = Picture {
            identity: self.identity(element, None),
            properties: String::new(),
            blip,
            sides,
            geometry: preset(mask.map_or("rect", |(_, name)| name)),
            effects: paint::shadow(element),
        };
        let equation = equation_body(element).map(|body| {
            let shape = Shape { identity: picture.identity.clone(), text_box: true, geometry: preset("rect"), body: Body { plain: body, math: None }, ..Shape::default() };
            shape.xml(&place)
        });
        Some(Drawn { xml: with_math(picture.xml(&place), equation), bounds: place.bounds(), groupable: true })
    }
}

fn equation_body(element: &Object) -> Option<String> {
    let root = xml::parse(element.filled("equationBody")?).ok()?;
    let body = root.child("p:txBody").filter(|body| body.children.first().is_some_and(|first| first.name == "a:bodyPr"))?;
    let clean = omml::serialize(body);
    clean.contains("<a14:m>").then(|| clean.replacen("<p:txBody", &format!("<p:txBody xmlns:m=\"{}\"", omml::MATH), 1))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn crops_shrink_the_frame_around_what_shows() {
        let crop = json!({"left": 20, "right": 0, "top": 0, "bottom": 50});
        let (place, sides) = cropped(crop.as_object(), Place::at(0.0, 0.0, 100.0, 80.0)).expect("crop");
        assert_eq!((place, sides), (Place::at(20.0, 0.0, 80.0, 40.0), [0.2, 0.0, 0.0, 0.5]));
        assert!(cropped(json!({"left": 0}).as_object(), place).is_none());
    }

    #[test]
    fn pictures_fill_or_fit_their_frame() {
        let place = Place::at(0.0, 0.0, 200.0, 100.0);
        assert_eq!(fitted(&Object::new(), PIXEL, place), (place, [0.0, 0.25, 0.0, 0.25]));
        let contain = json!({"objectFit": "contain"});
        assert_eq!(fitted(contain.as_object().expect("object"), PIXEL, place).0, Place::at(50.0, 0.0, 100.0, 100.0));
    }
}
