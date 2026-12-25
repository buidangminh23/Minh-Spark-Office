use super::layouts;
use super::page::OFFICE;
use super::slide::{NAMESPACES, SAME_COLORS, TREE};
use crate::package::Package;
use crate::rels::{rels_path, Rels, HEADER};

const DRAWING: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const COLOR_MAP: &str = "<p:clrMap bg1=\"lt1\" tx1=\"dk1\" bg2=\"lt2\" tx2=\"dk2\" accent1=\"accent1\" accent2=\"accent2\" accent3=\"accent3\" accent4=\"accent4\" accent5=\"accent5\" accent6=\"accent6\" hlink=\"hlink\" folHlink=\"folHlink\"/>";
const WHITE_PAGE: &str = "<p:bg><p:bgRef idx=\"1001\"><a:schemeClr val=\"bg1\"/></p:bgRef></p:bg>";
const COLORS: [(&str, &str); 10] = [
    ("dk2", "44546A"),
    ("lt2", "E7E6E6"),
    ("accent1", "4472C4"),
    ("accent2", "ED7D31"),
    ("accent3", "A5A5A5"),
    ("accent4", "FFC000"),
    ("accent5", "5B9BD5"),
    ("accent6", "70AD47"),
    ("hlink", "0563C1"),
    ("folHlink", "954F72"),
];
const LEVEL_STEP: u32 = 457_200;
const FIRST_LAYOUT_ID: u64 = 2_147_483_649;

pub fn text_font() -> String {
    ["latin", "ea", "cs"].iter().map(|name| format!("<a:{name} typeface=\"+mn-{}\"/>", if *name == "latin" { "lt" } else { name })).collect()
}

pub fn levels(properties: impl Fn(u32) -> String) -> String {
    (0..9).map(|level| format!("<a:lvl{}pPr{}</a:lvl{}pPr>", level + 1, properties(level), level + 1)).collect()
}

fn dark(size: u32, fonts: &str) -> String {
    format!("<a:defRPr sz=\"{size}\" kern=\"1200\"><a:solidFill><a:schemeClr val=\"tx1\"/></a:solidFill>{fonts}</a:defRPr>")
}

pub fn plain_levels(size: u32) -> String {
    levels(|level| format!(" marL=\"{}\" algn=\"l\" defTabSz=\"914400\" rtl=\"0\" eaLnBrk=\"1\" latinLnBrk=\"0\" hangingPunct=\"1\">{}", level * LEVEL_STEP, dark(size, &text_font())))
}

pub fn theme(name: &str) -> String {
    let colors: String = COLORS.iter().map(|(name, value)| format!("<a:{name}><a:srgbClr val=\"{value}\"/></a:{name}>")).collect();
    let font = |tag: &str, face: &str| format!("<a:{tag}><a:latin typeface=\"{face}\"/><a:ea typeface=\"\"/><a:cs typeface=\"\"/></a:{tag}>");
    let paint = "<a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill>";
    let line = |width: u32| format!("<a:ln w=\"{width}\" cap=\"flat\" cmpd=\"sng\" algn=\"ctr\">{paint}<a:prstDash val=\"solid\"/><a:miter lim=\"800000\"/></a:ln>");
    let effect = "<a:effectStyle><a:effectLst/></a:effectStyle>";
    format!(
        "{HEADER}<a:theme xmlns:a=\"{DRAWING}\" name=\"{name}\"><a:themeElements><a:clrScheme name=\"Office\"><a:dk1><a:sysClr val=\"windowText\" lastClr=\"000000\"/></a:dk1><a:lt1><a:sysClr val=\"window\" lastClr=\"FFFFFF\"/></a:lt1>{colors}</a:clrScheme><a:fontScheme name=\"Office\">{}{}</a:fontScheme><a:fmtScheme name=\"Office\"><a:fillStyleLst>{fills}</a:fillStyleLst><a:lnStyleLst>{}{}{}</a:lnStyleLst><a:effectStyleLst>{effects}</a:effectStyleLst><a:bgFillStyleLst>{fills}</a:bgFillStyleLst></a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>",
        font("majorFont", "Calibri Light"),
        font("minorFont", "Calibri"),
        line(6350),
        line(12_700),
        line(19_050),
        fills = paint.repeat(3),
        effects = effect.repeat(3)
    )
}

fn master_styles() -> String {
    const SIZES: [u32; 9] = [2800, 2400, 2000, 1800, 1800, 1800, 1800, 1800, 1800];
    let major = text_font().replace("+mn-", "+mj-");
    let title = format!("<a:lvl1pPr algn=\"l\" defTabSz=\"914400\" rtl=\"0\" eaLnBrk=\"1\" latinLnBrk=\"0\" hangingPunct=\"1\"><a:lnSpc><a:spcPct val=\"90000\"/></a:lnSpc><a:spcBef><a:spcPct val=\"0\"/></a:spcBef><a:buNone/>{}</a:lvl1pPr>", dark(4400, &major));
    let body = levels(|level| {
        let before = if level == 0 { 1000 } else { 500 };
        format!(
            " marL=\"{}\" indent=\"-228600\" algn=\"l\" defTabSz=\"914400\" rtl=\"0\" eaLnBrk=\"1\" latinLnBrk=\"0\" hangingPunct=\"1\"><a:lnSpc><a:spcPct val=\"90000\"/></a:lnSpc><a:spcBef><a:spcPts val=\"{before}\"/></a:spcBef><a:buFont typeface=\"Arial\"/><a:buChar char=\"•\"/>{}",
            level * LEVEL_STEP + 228_600,
            dark(SIZES[level as usize], &text_font())
        )
    });
    format!("<p:txStyles><p:titleStyle>{title}</p:titleStyle><p:bodyStyle>{body}</p:bodyStyle><p:otherStyle><a:defPPr><a:defRPr lang=\"vi-VN\"/></a:defPPr>{}</p:otherStyle></p:txStyles>", plain_levels(1800))
}

fn put(package: &mut Package, path: &str, xml: String, rels: &Rels) {
    package.put(path, xml);
    package.put(rels_path(path), rels.xml());
}

pub fn master(package: &mut Package, size: [i64; 2]) {
    let mut rels = Rels::default();
    let mut list = String::new();
    for (index, layout) in layouts::LAYOUTS.iter().enumerate() {
        let name = format!("slideLayout{}.xml", index + 1);
        let id = rels.add(&format!("{OFFICE}/slideLayout"), &format!("../slideLayouts/{name}"));
        list += &format!("<p:sldLayoutId id=\"{}\" r:id=\"{id}\"/>", FIRST_LAYOUT_ID + index as u64);
        let mut own = Rels::default();
        own.add(&format!("{OFFICE}/slideMaster"), "../slideMasters/slideMaster1.xml");
        let shapes = layouts::layout_shapes(layout, size);
        let xml = format!("{HEADER}<p:sldLayout {NAMESPACES} type=\"{}\" preserve=\"1\"><p:cSld name=\"{}\"><p:spTree>{TREE}{shapes}</p:spTree></p:cSld>{SAME_COLORS}</p:sldLayout>", layout.kind, layout.name);
        put(package, &format!("ppt/slideLayouts/{name}"), xml, &own);
    }
    rels.add(&format!("{OFFICE}/theme"), "../theme/theme1.xml");
    let shapes = layouts::master_shapes(size);
    let xml = format!("{HEADER}<p:sldMaster {NAMESPACES}><p:cSld>{WHITE_PAGE}<p:spTree>{TREE}{shapes}</p:spTree></p:cSld>{COLOR_MAP}<p:sldLayoutIdLst>{list}</p:sldLayoutIdLst>{}</p:sldMaster>", master_styles());
    put(package, "ppt/slideMasters/slideMaster1.xml", xml, &rels);
}

pub fn notes_master(package: &mut Package) {
    let mut rels = Rels::default();
    rels.add(&format!("{OFFICE}/theme"), "../theme/theme2.xml");
    let shapes = layouts::notes_shapes();
    let xml = format!("{HEADER}<p:notesMaster {NAMESPACES}><p:cSld>{WHITE_PAGE}<p:spTree>{TREE}{shapes}</p:spTree></p:cSld>{COLOR_MAP}<p:notesStyle>{}</p:notesStyle></p:notesMaster>", plain_levels(1200));
    put(package, "ppt/notesMasters/notesMaster1.xml", xml, &rels);
}

pub fn settings(package: &mut Package) {
    package.put("ppt/presProps.xml", format!("{HEADER}<p:presentationPr {NAMESPACES}/>"));
    package.put("ppt/tableStyles.xml", format!("{HEADER}<a:tblStyleLst xmlns:a=\"{DRAWING}\" def=\"{{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}}\"/>"));
    let slide = "<p:cSldViewPr snapToGrid=\"0\"><p:cViewPr><p:scale><a:sx n=\"100\" d=\"100\"/><a:sy n=\"100\" d=\"100\"/></p:scale><p:origin x=\"0\" y=\"0\"/></p:cViewPr><p:guideLst/></p:cSldViewPr>";
    let notes = "<p:notesTextViewPr><p:cViewPr><p:scale><a:sx n=\"1\" d=\"1\"/><a:sy n=\"1\" d=\"1\"/></p:scale><p:origin x=\"0\" y=\"0\"/></p:cViewPr></p:notesTextViewPr>";
    package.put("ppt/viewProps.xml", format!("{HEADER}<p:viewPr {NAMESPACES}><p:normalViewPr><p:restoredLeft sz=\"15611\"/><p:restoredTop sz=\"94610\"/></p:normalViewPr><p:slideViewPr>{slide}</p:slideViewPr>{notes}<p:gridSpacing cx=\"76200\" cy=\"76200\"/></p:viewPr>"));
}
