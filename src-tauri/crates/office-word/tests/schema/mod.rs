#![allow(dead_code)]

use quick_xml::events::{BytesStart, Event};
use quick_xml::reader::Reader;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{Cursor, Read};
use zip::ZipArchive;

const ORDERS: &[(&str, &str)] = &[
    ("w:pPr", "pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr shd tabs suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE autoSpaceDN bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents suppressOverlap jc textDirection textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr sectPr pPrChange"),
    ("w:rPr", "ins del rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath rPrChange"),
    ("w:tblPr", "tblStyle tblpPr tblOverlap bidiVisual tblStyleRowBandSize tblStyleColBandSize tblW jc tblCellSpacing tblInd tblBorders shd tblLayout tblCellMar tblLook tblCaption tblDescription"),
    ("w:tcPr", "cnfStyle tcW gridSpan hMerge vMerge tcBorders shd noWrap tcMar textDirection tcFitText vAlign hideMark"),
    ("w:sectPr", "headerReference footerReference footnotePr endnotePr type pgSz pgMar paperSrc pgBorders lnNumType pgNumType cols formProt vAlign noEndnote titlePg textDirection bidi rtlGutter docGrid printerSettings sectPrChange"),
    ("w:lvl", "start numFmt lvlRestart pStyle isLgl suff lvlText lvlPicBulletId legacy lvlJc pPr rPr"),
    ("w:style", "name aliases basedOn next link autoRedefine hidden uiPriority semiHidden unhideWhenUsed qFormat locked personal personalCompose personalReply rsid pPr rPr tblPr trPr tcPr tblStylePr"),
    ("w:settings", "writeProtection view zoom removePersonalInformation removeDateAndTime doNotDisplayPageBoundaries displayBackgroundShape embedTrueTypeFonts embedSystemFonts saveSubsetFonts mirrorMargins alignBordersAndEdges gutterAtTop hideSpellingErrors hideGrammaticalErrors proofState attachedTemplate linkStyles stylePaneFormatFilter documentType trackRevisions documentProtection defaultTabStop autoHyphenation consecutiveHyphenLimit hyphenationZone evenAndOddHeaders characterSpacingControl updateFields footnotePr endnotePr compat docVars rsids mathPr themeFontLang clrSchemeMapping shapeDefaults decimalSymbol listSeparator"),
    ("w:tbl", "tblPr tblGrid tr"),
    ("w:tr", "tblPrEx trPr tc"),
    ("w:numbering", "numPicBullet abstractNum num"),
    ("w:pBdr", "top left bottom right between bar"),
    ("w:tblBorders", "top left bottom right insideH insideV"),
    ("w:tcBorders", "top left bottom right insideH insideV"),
    ("w:pgBorders", "top left bottom right"),
    ("w:styles", "docDefaults latentStyles style"),
    ("w:document", "background body"),
    ("w:sdt", "sdtPr sdtEndPr sdtContent"),
    ("wp:inline", "extent effectExtent docPr cNvGraphicFramePr graphic"),
    ("wp:anchor", "simplePos positionH positionV extent effectExtent wrapNone wrapSquare wrapTight wrapThrough wrapTopAndBottom docPr cNvGraphicFramePr graphic"),
    ("wps:wsp", "cNvPr cNvSpPr cNvCnPr spPr style txbx bodyPr"),
    ("pic:pic", "nvPicPr blipFill spPr"),
    ("m:naryPr", "chr limLoc grow subHide supHide ctrlPr"),
    ("m:nary", "naryPr sub sup e"),
    ("m:f", "fPr num den"),
    ("m:rad", "radPr deg e"),
    ("m:d", "dPr e"),
    ("m:dPr", "begChr sepChr endChr grow shp ctrlPr"),
    ("m:r", "rPr t"),
];
const LINKED: [&str; 4] = ["r:id", "r:embed", "r:link", "r:pict"];

#[derive(Clone, Debug, Default)]
pub struct Tag {
    pub name: String,
    pub attrs: HashMap<String, String>,
    pub children: Vec<Tag>,
    pub text: String,
}

fn local(name: &str) -> &str {
    name.rsplit(':').next().unwrap_or(name)
}

fn opened(tag: &BytesStart<'_>) -> Tag {
    let attrs = tag.attributes().map(|entry| entry.expect("an attribute reads"));
    let attrs = attrs.map(|entry| (String::from_utf8_lossy(entry.key.as_ref().as_bytes()).into_owned(), entry.normalized_value(quick_xml::XmlVersion::Implicit1_0).expect("a value reads").into_owned())).collect();
    Tag { name: String::from_utf8_lossy(tag.name().as_ref().as_bytes()).into_owned(), attrs, ..Tag::default() }
}

pub fn tree(bytes: &[u8]) -> Tag {
    let source = std::str::from_utf8(bytes).expect("the part is UTF-8");
    let mut reader = Reader::from_str(source);
    let mut stack = vec![Tag::default()];
    loop {
        match reader.read_event().expect("the part is well formed") {
            Event::Eof => break,
            Event::Start(tag) => stack.push(opened(&tag)),
            Event::Empty(tag) => stack.last_mut().expect("a parent").children.push(opened(&tag)),
            Event::Text(text) => stack.last_mut().expect("a parent").text.push_str(&text),
            Event::End(_) => {
                let done = stack.pop().expect("an open tag");
                stack.last_mut().expect("a parent").children.push(done);
            }
            _ => {}
        }
    }
    stack.remove(0).children.remove(0)
}

impl Tag {
    pub fn all(&self, name: &str) -> Vec<&Tag> {
        let mut out = Vec::new();
        self.walk(&mut |tag| {
            if tag.name == name {
                out.push(tag);
            }
        });
        out
    }

    pub fn walk<'a>(&'a self, visit: &mut impl FnMut(&'a Tag)) {
        visit(self);
        self.children.iter().for_each(|child| child.walk(visit));
    }

    pub fn get(&self, name: &str) -> &str {
        self.attrs.get(name).map_or("", String::as_str)
    }

    pub fn child(&self, name: &str) -> Option<&Tag> {
        self.children.iter().find(|child| child.name == name)
    }
}

pub fn parts(bytes: &[u8]) -> BTreeMap<String, Vec<u8>> {
    let mut archive = ZipArchive::new(Cursor::new(bytes)).expect("the file is a package");
    let mut out = BTreeMap::new();
    for at in 0..archive.len() {
        let mut file = archive.by_index(at).expect("a part");
        let mut data = Vec::new();
        file.read_to_end(&mut data).expect("a part reads");
        out.insert(file.name().expect("a name").to_string(), data);
    }
    out
}

fn check_order(tag: &Tag, faults: &mut Vec<String>) {
    let Some(order) = ORDERS.iter().find(|entry| entry.0 == tag.name).map(|entry| entry.1.split(' ').collect::<Vec<_>>()) else { return };
    let mut last = 0;
    for child in &tag.children {
        match order.iter().position(|name| *name == local(&child.name)) {
            Some(at) if at < last && !(tag.name == "w:sectPr" && at < 2) => faults.push(format!("{} is out of order in {}", child.name, tag.name)),
            Some(at) => last = at,
            None => faults.push(format!("{} is not known in {}", child.name, tag.name)),
        }
    }
}

fn check_shape(tag: &Tag, faults: &mut Vec<String>) {
    let ends = |name: &str| tag.children.last().is_some_and(|last| last.name == name);
    if ["w:tc", "w:txbxContent"].contains(&tag.name.as_str()) && !ends("w:p") {
        faults.push(format!("{} does not end with a paragraph", tag.name));
    }
    if tag.name == "w:body" && !ends("w:sectPr") {
        faults.push("the body does not end with a section".to_owned());
    }
    if tag.name == "w:p" && tag.children.iter().skip(1).any(|child| child.name == "w:pPr") {
        faults.push("a paragraph look is not first".to_owned());
    }
    if tag.name == "w:p" && tag.children.iter().any(|child| ["w:p", "w:tbl"].contains(&child.name.as_str())) {
        faults.push("a paragraph holds a block".to_owned());
    }
}

fn links(all: &BTreeMap<String, Vec<u8>>, part: &str) -> HashMap<String, (String, bool)> {
    let (folder, name) = part.rsplit_once('/').unwrap_or(("", part));
    let Some(bytes) = all.get(&format!("{folder}/_rels/{name}.rels").trim_start_matches('/').to_owned()) else { return HashMap::new() };
    let entry = |link: &Tag| {
        let target = link.get("Target");
        let path = if let Some(rooted) = target.strip_prefix('/') { rooted.to_owned() } else { format!("{folder}/{target}").trim_start_matches('/').to_owned() };
        (link.get("Id").to_owned(), (path, link.get("TargetMode") == "External"))
    };
    tree(bytes).children.iter().map(entry).collect()
}

fn check_links(all: &BTreeMap<String, Vec<u8>>, part: &str, root: &Tag, faults: &mut Vec<String>) {
    let links = links(all, part);
    for (path, external) in links.values() {
        if !external && !all.contains_key(path) {
            faults.push(format!("{part} links to the missing {path}"));
        }
    }
    root.walk(&mut |tag| {
        for name in LINKED {
            if tag.attrs.get(name).is_some_and(|id| !links.contains_key(id)) {
                faults.push(format!("{part} uses the unknown link {}", tag.get(name)));
            }
        }
    });
}

fn check_prefixes(root: &Tag, faults: &mut Vec<String>) {
    let mut declared = HashSet::from(["xml", "xmlns"]);
    let mut used = HashSet::new();
    root.walk(&mut |tag| {
        declared.extend(tag.attrs.keys().filter_map(|name| name.strip_prefix("xmlns:")));
        used.extend(std::iter::once(&tag.name).chain(tag.attrs.keys()).filter_map(|name| name.split_once(':')).map(|name| name.0));
        used.extend(tag.get("mc:Ignorable").split_whitespace());
    });
    used.difference(&declared).for_each(|prefix| faults.push(format!("{} uses the unknown prefix {prefix}", root.name)));
}

fn check_ids(root: &Tag, faults: &mut Vec<String>) {
    for name in ["wp:docPr", "w:bookmarkStart"] {
        let mut seen = HashSet::new();
        for tag in root.all(name) {
            let id = if name == "wp:docPr" { tag.get("id") } else { tag.get("w:id") };
            if !seen.insert(id.to_owned()) {
                faults.push(format!("{name} {id} is used twice"));
            }
        }
    }
    let kinds: Vec<&str> = root.all("w:fldChar").into_iter().map(|mark| mark.get("w:fldCharType")).collect();
    let count = |kind: &str| kinds.iter().filter(|own| **own == kind).count();
    if count("begin") != count("end") {
        faults.push("a field is not closed".to_owned());
    }
}

pub fn faults(bytes: &[u8]) -> Vec<String> {
    let all = parts(bytes);
    let mut faults = Vec::new();
    let types = tree(&all["[Content_Types].xml"]);
    for name in all.keys().filter(|name| *name != "[Content_Types].xml") {
        let extension = name.rsplit('.').next().unwrap_or_default();
        let known = types.children.iter().any(|entry| entry.get("PartName") == format!("/{name}") || entry.get("Extension").eq_ignore_ascii_case(extension));
        if !known {
            faults.push(format!("{name} has no content type"));
        }
    }
    for (name, bytes) in all.iter().filter(|part| part.0.starts_with("word/") && part.0.ends_with(".xml") && !part.0.contains("theme")) {
        let root = tree(bytes);
        check_links(&all, name, &root, &mut faults);
        check_ids(&root, &mut faults);
        check_prefixes(&root, &mut faults);
        root.walk(&mut |tag| {
            check_order(tag, &mut faults);
            check_shape(tag, &mut faults);
        });
    }
    faults
}
