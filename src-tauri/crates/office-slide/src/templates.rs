pub struct Template {
    pub id: &'static str,
    pub name: &'static str,
    pub content: &'static str,
}

pub const TEMPLATES: [Template; 2] = [
    Template { id: "pitch", name: "Kế hoạch phát triển & Báo cáo quý", content: include_str!("templates/pitch.json") },
    Template { id: "launch", name: "Ra mắt sản phẩm mới", content: include_str!("templates/launch.json") },
];
