use crate::app::App;
use crate::{Act, ItemKind, Popup, RibbonGroup, RibbonItem};
use office_core::FileKind;
use slint::{Color, Image, ModelRc, VecModel};

pub(crate) mod tints {
    pub(crate) const GREEN: u32 = 0x10_7c41;
    pub(crate) const BLUE: u32 = 0x25_63eb;
    pub(crate) const SKY: u32 = 0x02_84c7;
    pub(crate) const INDIGO: u32 = 0x4f_46e5;
    pub(crate) const VIOLET: u32 = 0x7c_3aed;
    pub(crate) const TEAL: u32 = 0x0d_9488;
    pub(crate) const DEEP_TEAL: u32 = 0x0f_766e;
    pub(crate) const AMBER: u32 = 0xd9_7706;
    pub(crate) const GOLD: u32 = 0xca_8a04;
    pub(crate) const ORANGE: u32 = 0xea_580c;
    pub(crate) const RED: u32 = 0xdc_2626;
    pub(crate) const SLATE: u32 = 0x47_5569;
    pub(crate) const INK: u32 = 0x37_4151;
}

use tints::INK;

macro_rules! icons {
    ($($name:literal),* $(,)?) => {
        fn icon_bytes(name: &str) -> Option<&'static [u8]> {
            match name {
                $($name => Some(include_bytes!(concat!("../../ui/icons/", $name, ".svg"))),)*
                _ => None,
            }
        }
    };
}

icons!(
    "accessibility", "arrow-down-to-line", "arrow-down-up", "arrow-up-down", "arrow-up-to-line", "bold", "bookmark", "bot", "calculator", "chart-column", "chart-no-axes-column", "chevron-down", "chevron-left", "chevron-right", "chevron-up", "circle",
    "circle-question-mark", "clipboard-paste", "code-xml", "columns-3", "copy", "copy-check", "corner-down-right", "corner-up-right", "crosshair", "dollar-sign", "download", "eraser", "eye", "eye-off", "file-check", "file-code", "file-json",
    "file-spreadsheet", "file-text", "fold-vertical", "funnel", "grid-3x3", "group", "history", "image", "italic", "layers", "link-2", "list-filter", "list-video", "lock", "maximize-2", "message-square", "minimize-2", "mouse-pointer-click", "omega",
    "paintbrush", "palette", "pencil-ruler", "percent", "plus", "printer", "rotate-cw", "rows-3", "save", "scissors", "search", "separator-horizontal", "shapes", "sigma", "sliders-horizontal", "snowflake", "sparkles", "split", "square-check", "stamp",
    "sticky-note", "strikethrough", "table", "table-properties", "text-align-center", "text-align-end", "text-align-start", "text-cursor-input", "text-wrap", "trash-2", "trending-up", "tv", "type", "underline", "unfold-vertical", "ungroup", "upload",
    "zap", "zoom-in", "zoom-out",
    "arrow-left", "file-plus", "play", "file-pen", "signature", "folder-open", "camera", "info", "x", "chevrons-left", "chevrons-right", "move-horizontal", "rectangle-horizontal", "rotate-ccw", "image-plus", "hash", "panel-left", "maximize", "file-minus", "file-output", "keyboard", "book-open", "scan-text", "crop", "share", "share-2",
    "align-center-horizontal", "blend", "box", "calendar", "copy-plus", "droplets", "highlighter", "languages", "layout-grid", "layout-template", "list", "list-indent-decrease", "list-indent-increase", "list-ordered", "move-diagonal", "paint-bucket", "panel-top", "pen", "proportions", "replace", "square", "square-round-corner", "square-stack", "swatch-book", "text-align-justify", "timer", "users", "video", "volume-2", "workflow",
    "arrow-right", "file", "list-checks", "mail", "mic", "minus", "quote", "subscript", "superscript",
    "a-large-small", "qr-code",
    "triangles-centerline-dashed-horizontal", "triangles-centerline-dashed-vertical",
);

pub(crate) struct Item {
    pub kind: ItemKind,
    pub label: &'static str,
    pub hint: &'static str,
    pub icon: &'static str,
    pub tint: u32,
    pub act: Act,
    pub value: &'static str,
    pub popup: Popup,
    pub width: f32,
}

pub(crate) struct Group {
    pub title: &'static str,
    pub large: &'static [Item],
    pub upper: &'static [Item],
    pub lower: &'static [Item],
    pub after: &'static [Item],
}

pub(crate) const fn item(kind: ItemKind, label: &'static str, icon: &'static str, tint: u32) -> Item {
    Item { kind, label, hint: "", icon, tint, act: Act::Full, value: "", popup: Popup::None, width: 0.0 }
}

pub(crate) const fn web(label: &'static str, icon: &'static str, tint: u32) -> Item {
    item(ItemKind::Large, label, icon, tint)
}

pub(crate) const fn large(label: &'static str, icon: &'static str, tint: u32, act: Act) -> Item {
    Item { act, ..web(label, icon, tint) }
}

pub(crate) const fn opens(label: &'static str, icon: &'static str, tint: u32, popup: Popup) -> Item {
    Item { popup, ..web(label, icon, tint) }
}

pub(crate) const fn small(hint: &'static str, icon: &'static str, tint: u32, act: Act) -> Item {
    Item { hint, act, ..item(ItemKind::Small, "", icon, tint) }
}

pub(crate) const fn letters(label: &'static str, hint: &'static str, act: Act, value: &'static str) -> Item {
    Item { hint, act, value, ..item(ItemKind::Small, label, "", INK) }
}

pub(crate) const fn compact(label: &'static str, icon: &'static str, tint: u32, act: Act) -> Item {
    Item { act, ..item(ItemKind::Compact, label, icon, tint) }
}

pub(crate) const fn compact_opens(label: &'static str, icon: &'static str, tint: u32, popup: Popup) -> Item {
    Item { popup, ..item(ItemKind::Compact, label, icon, tint) }
}

pub(crate) const fn choice(hint: &'static str, popup: Popup, width: f32) -> Item {
    Item { hint, popup, width, ..item(ItemKind::Choice, "", "", INK) }
}

pub(crate) const fn group(title: &'static str, large: &'static [Item]) -> Group {
    Group { title, large, upper: &[], lower: &[], after: &[] }
}

impl App {
    pub(super) fn icon(&self, name: &'static str) -> Image {
        let load = || icon_bytes(name).and_then(|bytes| Image::load_from_svg_data(bytes).ok()).unwrap_or_default();
        self.desk.icons.borrow_mut().entry(name).or_insert_with(load).clone()
    }

    fn ribbon_items(&self, items: &[Item]) -> ModelRc<RibbonItem> {
        let shown = |item: &Item| RibbonItem {
            kind: item.kind,
            label: self.text.t(item.label).into(),
            hint: self.text.t(item.hint).into(),
            icon: self.icon(item.icon),
            tint: Color::from_argb_encoded(0xff00_0000 | item.tint),
            act: item.act,
            value: item.value.into(),
            popup: item.popup,
            width: item.width,
        };
        ModelRc::new(VecModel::from(items.iter().map(shown).collect::<Vec<_>>()))
    }

    pub(crate) fn put_context(&self, context: Option<usize>) {
        let first = self.with_tab(|open| {
            let base = open.paper.facts().ribbons.len() as i32;
            let changed = open.context != context;
            open.context = context;
            if changed {
                open.ribbon = if context.is_some() { base } else if open.ribbon >= base { open.paper.facts().first_ribbon } else { open.ribbon };
            }
            changed
        });
        if first.unwrap_or_default() {
            self.show_frame();
        }
    }

    pub(super) fn show_ribbon(&self, tab: i32) {
        let Some((facts, context)) = self.with_tab(|open| (open.paper.facts(), open.context)) else { return };
        let tabs: Vec<_> = tabs_of(facts.kind).iter().copied().chain(context.map(|index| facts.contexts[index].1)).collect();
        let tab = usize::try_from(tab).unwrap_or_default().min(tabs.len() - 1);
        self.with_tab(|open| open.ribbon = tab as i32);
        let shown = |group: &Group| RibbonGroup {
            title: self.text.t(group.title).into(),
            large: self.ribbon_items(group.large),
            upper: self.ribbon_items(group.upper),
            lower: self.ribbon_items(group.lower),
            after: self.ribbon_items(group.after),
        };
        let editor = self.editor();
        editor.set_ribbon(tab as i32);
        editor.set_groups(ModelRc::new(VecModel::from(tabs[tab].iter().map(shown).collect::<Vec<_>>())));
    }
}

fn tabs_of(kind: FileKind) -> &'static [&'static [Group]] {
    match kind {
        FileKind::Pdf => &crate::pdf::RIBBON,
        FileKind::Slide => &crate::slide::RIBBON,
        FileKind::Doc => &crate::doc::RIBBON,
        _ => &crate::sheet::RIBBON,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_button_has_its_icon() {
        let items = crate::sheet::RIBBON.iter().chain(&crate::pdf::RIBBON).chain(&crate::slide::RIBBON).chain(&crate::doc::RIBBON).chain(crate::slide::CONTEXTS.iter().chain(crate::doc::CONTEXTS).map(|(_, groups)| groups)).flat_map(|groups| groups.iter()).flat_map(|group| [group.large, group.upper, group.lower, group.after]).flatten();
        let missing: Vec<_> = items.filter(|item| !item.icon.is_empty() && icon_bytes(item.icon).is_none()).map(|item| item.icon).collect();
        let buttons = crate::sheet::FACTS.buttons.iter().chain(crate::pdf::FACTS.buttons).chain(crate::slide::FACTS.buttons).chain(crate::doc::FACTS.buttons);
        let unseen: Vec<_> = buttons.filter(|button| icon_bytes(button.icon).is_none()).map(|button| button.icon).collect();
        assert!(missing.is_empty() && unseen.is_empty(), "{missing:?} {unseen:?}");
    }
}
