use std::io::{Cursor, Write};
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

const MAIN: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const LINKS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE: &str = "http://schemas.openxmlformats.org/package/2006";

pub const STYLES: &str = r##"<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.0&quot; m&quot;"/></numFmts>
<fonts count="4"><font><sz val="12"/><color theme="1"/><name val="Times New Roman"/><family val="1"/></font><font><b/><sz val="14"/><color rgb="FFFF0000"/><name val="Times New Roman"/></font><font><i/><u val="double"/><strike/><sz val="12"/><color theme="4" tint="-0.249977111117893"/><name val="Calibri"/><scheme val="minor"/></font><font><vertAlign val="superscript"/><sz val="12"/><name val="Segoe UI"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor theme="0" tint="-0.14999847407452621"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor indexed="13"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border diagonalUp="1"><left style="thin"><color indexed="64"/></left><right style="medium"><color rgb="FF00B050"/></right><top style="dashDotDot"><color auto="1"/></top><bottom style="double"/><diagonal style="hair"><color theme="5"/></diagonal></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="14"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf numFmtId="164" fontId="2" fillId="3" borderId="0" xfId="0"><alignment horizontal="right" indent="2" shrinkToFit="1"/></xf>
<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="43" fontId="3" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" quotePrefix="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"><alignment horizontal="centerContinuous"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"><protection locked="0" hidden="1"/></xf><xf numFmtId="9" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="22" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="4" fontId="1" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"><alignment vertical="top" textRotation="0"/></xf></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="0"/><tableStyles count="0" defaultTableStyle="TableStyleMedium9"/>"##;

const THEME: &str = r#"<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office"><a:themeElements><a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1F497D"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2><a:accent1><a:srgbClr val="4F81BD"/></a:accent1><a:accent2><a:srgbClr val="C0504D"/></a:accent2><a:accent3><a:srgbClr val="9BBB59"/></a:accent3><a:accent4><a:srgbClr val="8064A2"/></a:accent4><a:accent5><a:srgbClr val="4BACC6"/></a:accent5><a:accent6><a:srgbClr val="F79646"/></a:accent6><a:hlink><a:srgbClr val="0000FF"/></a:hlink><a:folHlink><a:srgbClr val="800080"/></a:folHlink></a:clrScheme><a:fontScheme name="Office"><a:majorFont><a:latin typeface="Cambria"/><a:ea typeface=""/><a:cs typeface=""/><a:font script="Viet" typeface="Times New Roman"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/><a:font script="Viet" typeface="Arial"/></a:minorFont></a:fontScheme><a:fmtScheme name="Office"/></a:themeElements></a:theme>"#;

pub struct Page<'a> {
    pub name: &'a str,
    pub state: &'a str,
    pub body: &'a str,
}

pub struct Workbook<'a> {
    pub pages: Vec<Page<'a>>,
    pub texts: &'a str,
    pub styles: &'a str,
    pub names: &'a str,
    pub properties: &'a str,
    pub extra: Vec<(&'a str, &'a str)>,
}

impl<'a> Workbook<'a> {
    pub fn of(body: &'a str) -> Self {
        Self { pages: vec![Page { name: "Tính", state: "visible", body }], texts: "<si><t>Tổng</t></si>", styles: STYLES, names: "", properties: "", extra: Vec::new() }
    }

    pub fn bytes(&self) -> Vec<u8> {
        let mut sheets = String::new();
        let mut links = String::new();
        let mut types = String::new();
        let mut parts = Vec::new();
        for (index, page) in self.pages.iter().enumerate() {
            let number = index + 1;
            sheets.push_str(&format!(r#"<sheet name="{}" sheetId="{number}" state="{}" r:id="rId{number}"/>"#, page.name, page.state));
            links.push_str(&format!(r#"<Relationship Id="rId{number}" Type="{LINKS}/worksheet" Target="worksheets/sheet{number}.xml"/>"#));
            types.push_str(&format!(r#"<Override PartName="/xl/worksheets/sheet{number}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>"#));
            parts.push((format!("xl/worksheets/sheet{number}.xml"), format!(r#"<worksheet xmlns="{MAIN}" xmlns:r="{LINKS}">{}</worksheet>"#, page.body)));
        }
        for (kind, target) in [("styles", "styles.xml"), ("sharedStrings", "sharedStrings.xml"), ("theme", "theme/theme1.xml")] {
            links.push_str(&format!(r#"<Relationship Id="{kind}" Type="{LINKS}/{kind}" Target="{target}"/>"#));
        }
        let names = if self.names.is_empty() { String::new() } else { format!("<definedNames>{}</definedNames>", self.names) };
        parts.extend([
            ("[Content_Types].xml".to_owned(), format!(r#"<Types xmlns="{PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>{types}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/><Override PartName="/xl/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/></Types>"#)),
            ("_rels/.rels".to_owned(), format!(r#"<Relationships xmlns="{PACKAGE}/relationships"><Relationship Id="rId1" Type="{LINKS}/officeDocument" Target="xl/workbook.xml"/></Relationships>"#)),
            ("xl/_rels/workbook.xml.rels".to_owned(), format!(r#"<Relationships xmlns="{PACKAGE}/relationships">{links}</Relationships>"#)),
            ("xl/workbook.xml".to_owned(), format!(r#"<workbook xmlns="{MAIN}" xmlns:r="{LINKS}">{}<sheets>{sheets}</sheets>{names}</workbook>"#, self.properties)),
            ("xl/styles.xml".to_owned(), format!(r#"<styleSheet xmlns="{MAIN}">{}</styleSheet>"#, self.styles)),
            ("xl/sharedStrings.xml".to_owned(), format!(r#"<sst xmlns="{MAIN}">{}</sst>"#, self.texts)),
            ("xl/theme/theme1.xml".to_owned(), THEME.to_owned()),
        ]);
        parts.extend(self.extra.iter().map(|(path, text)| ((*path).to_owned(), (*text).to_owned())));
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        for (path, text) in parts {
            writer.start_file(path, SimpleFileOptions::default()).unwrap();
            writer.write_all(format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n{text}").as_bytes()).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }
}
