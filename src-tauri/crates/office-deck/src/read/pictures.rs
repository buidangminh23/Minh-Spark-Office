use super::env::{file_name, Env};
use super::frame::Frame;
use super::placeholder::Slot;
use super::shapes::{mask, put_shadow, Place};
use crate::js::{self, Fields, Object};
use crate::linked;
use crate::package::extension;
use crate::percent;
use crate::write::PIXEL;
use crate::xml::Node;

const PERCENT: f64 = 100_000.0;
const MAX_CROP: f64 = 0.95;
const EMU_PER_PIXEL: f64 = 9525.0;
const EMBED_LIMIT: usize = 100 * 1024 * 1024;
const MEDIA_TYPES: [(&str, &str); 15] = [
    ("mp4", "video/mp4"),
    ("m4v", "video/x-m4v"),
    ("mov", "video/quicktime"),
    ("webm", "video/webm"),
    ("ogv", "video/ogg"),
    ("mpg", "video/mpeg"),
    ("mpeg", "video/mpeg"),
    ("avi", "video/x-msvideo"),
    ("wmv", "video/x-ms-wmv"),
    ("mp3", "audio/mpeg"),
    ("wav", "audio/wav"),
    ("m4a", "audio/mp4"),
    ("aac", "audio/aac"),
    ("ogg", "audio/ogg"),
    ("wma", "audio/x-ms-wma"),
];

#[derive(Clone, Copy)]
struct Crop {
    top: f64,
    right: f64,
    bottom: f64,
    left: f64,
}

impl Crop {
    fn read(fill: Option<&Node>) -> Option<Self> {
        let rect = fill?.child("a:srcRect")?;
        let side = |name: &str| js::parse_int(rect.attr(name).unwrap_or("0")).map(|value| value / PERCENT);
        let crop = Self { left: side("l")?, top: side("t")?, right: side("r")?, bottom: side("b")? };
        let sides = [crop.left, crop.top, crop.right, crop.bottom];
        let usable = sides.iter().all(|side| *side >= 0.0) && sides.iter().any(|side| *side > 0.0);
        (usable && crop.left + crop.right <= MAX_CROP && crop.top + crop.bottom <= MAX_CROP).then_some(crop)
    }

    fn whole_frame(&self, frame: Frame) -> Frame {
        let cx = frame.cx / (1.0 - self.left - self.right);
        let cy = frame.cy / (1.0 - self.top - self.bottom);
        let side = |flip: bool| if flip { -1.0 } else { 1.0 };
        let dx = (self.left - self.right) * cx * side(frame.flip_h) / 2.0;
        let dy = (self.top - self.bottom) * cy * side(frame.flip_v) / 2.0;
        let (sin, cos) = frame.rotation.to_radians().sin_cos();
        let center_x = frame.x + frame.cx / 2.0 - (dx * cos - dy * sin);
        let center_y = frame.y + frame.cy / 2.0 - (dx * sin + dy * cos);
        Frame { x: center_x - cx / 2.0, y: center_y - cy / 2.0, cx, cy, ..frame }
    }

    fn fields(&self) -> Object {
        let sides = [("top", self.top), ("right", self.right), ("bottom", self.bottom), ("left", self.left)];
        sides.into_iter().map(|(name, value)| (name.to_owned(), js::number(value * 100.0))).collect()
    }
}

enum Media {
    Online(String),
    Embedded { video: bool, url: String, name: String, trims: [f64; 2] },
}

pub fn read(node: &Node, env: &Env, place: &Place) -> Option<Object> {
    let slot = Slot::read(node, "p:nvPicPr");
    if slot.is_some() && place.skip_placeholders {
        return None;
    }
    let properties = node.child("p:spPr");
    let own = Frame::read(properties.and_then(|node| node.child("a:xfrm")));
    let frame = place.transform.apply(own.or_else(|| env.inherited_frame(slot.as_ref()?))?);
    let blip = node.path(&["p:blipFill", "a:blip"]);
    let alt = node.path(&["p:nvPicPr", "p:cNvPr"]).and_then(|node| node.attr("descr"));
    let embedded = env.picture(blip.and_then(|blip| picture_id(blip, env)));
    let online = match media(node, env) {
        Some(Media::Online(url)) => Some(url),
        Some(media) => return Some(media_element(media, embedded, env.placed("", &frame, place.group))),
        None => None,
    };
    let link = || blip.and_then(|blip| env.rels.get(blip.attr("r:link")?)).filter(|rel| rel.external);
    let size = || [js::round(frame.cx / EMU_PER_PIXEL), js::round(frame.cy / EMU_PER_PIXEL)];
    let source = embedded.or_else(|| link().map(|rel| linked::source(&rel.target, alt.unwrap_or_default(), size())))?;
    let crop = Crop::read(node.child("p:blipFill"));
    let mut element = env.placed("image", &crop.map_or(frame, |crop| crop.whole_frame(frame)), place.group);
    element.put_some("crop", crop.map(|crop| crop.fields()));
    element.put("src", source);
    element.put_some("alt", alt);
    element.put("shapeShadow", false);
    put_shadow(&mut element, properties, env);
    put_look(&mut element, node, &frame);
    element.put_some("link", online.map(url_link));
    Some(element)
}

fn url_link(url: String) -> Object {
    let mut link = Object::new();
    link.put("kind", "url");
    link.put("url", url);
    link
}

fn put_look(element: &mut Object, node: &Node, frame: &Frame) {
    element.put("objectFit", "fill");
    element.put("borderRadius", 0);
    element.put_flag("flipH", frame.flip_h);
    element.put_flag("flipV", frame.flip_v);
    element.put_some("imageMask", mask(node.path(&["p:spPr", "a:prstGeom"]).and_then(|node| node.attr("prst"))));
    let blip = node.path(&["p:blipFill", "a:blip"]);
    let alpha = blip.and_then(|blip| blip.child("a:alphaModFix")?.attr("amt")).and_then(js::parse_int).map(|amount| amount / PERCENT);
    element.put_some("opacity", alpha.filter(|alpha| (0.0..1.0).contains(alpha)).map(js::number));
}

fn picture_id<'a>(blip: &'a Node, env: &Env) -> Option<&'a str> {
    let shown = blip.attr("r:embed");
    let is_stand_in = shown.and_then(|id| env.shared.package.bytes(env.rels.part(id)?)) == Some(PIXEL);
    let vector = blip.first("asvg:svgBlip").and_then(|vector| vector.attr("r:embed"));
    vector.filter(|_| is_stand_in).or(shown)
}

fn media_element(media: Media, poster: Option<String>, mut element: Object) -> Object {
    let Media::Embedded { video, url, name, trims } = media else { return element };
    let mut data = Object::new();
    data.put("url", url);
    if video {
        data.put_some("poster", poster);
        for (key, value) in ["trimStart", "trimTail"].into_iter().zip(trims) {
            data.put_some(key, (value > 0.0).then(|| js::number(value)));
        }
    } else {
        data.put("name", name);
    }
    element.put("type", if video { "video" } else { "audio" });
    element.put(if video { "videoData" } else { "audioData" }, data);
    element
}

fn media(node: &Node, env: &Env) -> Option<Media> {
    let properties = node.path(&["p:nvPicPr", "p:nvPr"])?;
    let file = properties.child("a:videoFile").or_else(|| properties.child("a:audioFile"))?;
    let extra = properties.first("p14:media");
    let trim = extra.and_then(|extra| extra.child("p14:trim"));
    let trims = ["st", "end"].map(|name| trim.and_then(|trim| js::parse_float(trim.attr(name)?)).unwrap_or(0.0) / 1000.0);
    for id in [extra.and_then(|extra| extra.attr("r:embed")), file.attr("r:link")].into_iter().flatten() {
        let Some(relation) = env.rels.get(id) else { continue };
        if relation.external {
            return Some(Media::Online(relation.target.clone()));
        }
        let decoded = percent::decode(file_name(&relation.target));
        let name = decoded.split(['?', '#']).next().unwrap_or_default();
        let kind = extension(name);
        let mime = MEDIA_TYPES.iter().find(|(key, _)| *key == kind).map(|(_, mime)| *mime);
        let (Some(mime), Some(bytes)) = (mime, env.shared.package.bytes(&relation.target)) else { continue };
        let fits = bytes.len() <= env.media_limit.unwrap_or(EMBED_LIMIT).min(EMBED_LIMIT);
        let Some(url) = fits.then(|| env.shared.data_url(&relation.target, mime)).flatten() else {
            env.shared.notice(format!("Tệp phương tiện {name} quá lớn để mở trong bài"));
            return None;
        };
        let video = file.local() == "videoFile" && !mime.starts_with("audio/");
        return Some(Media::Embedded { video, url, name: name.to_owned(), trims });
    }
    None
}
