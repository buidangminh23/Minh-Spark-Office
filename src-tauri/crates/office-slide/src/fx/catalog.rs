use super::effect_table::{ANIMATIONS, TRANSITIONS};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Category {
    Entrance,
    Emphasis,
    Exit,
    Motion,
}

impl Category {
    pub const ALL: [Self; 4] = [Self::Entrance, Self::Emphasis, Self::Exit, Self::Motion];

    pub fn id(self) -> &'static str {
        match self {
            Self::Entrance => "entrance",
            Self::Emphasis => "emphasis",
            Self::Exit => "exit",
            Self::Motion => "motion-path",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Entrance => "Lối vào (Entrance)",
            Self::Emphasis => "Nhấn mạnh (Emphasis)",
            Self::Exit => "Lối thoát (Exit)",
            Self::Motion => "Đường chuyển động (Motion Paths)",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Animation {
    pub id: &'static str,
    pub base: &'static str,
    pub label: &'static str,
    pub category: Category,
    pub seconds: f64,
    pub direction: Option<&'static str>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TransitionGroup {
    Subtle,
    Exciting,
    Dynamic,
}

impl TransitionGroup {
    pub const ALL: [Self; 3] = [Self::Subtle, Self::Exciting, Self::Dynamic];

    pub fn label(self) -> &'static str {
        match self {
            Self::Subtle => "Nhẹ nhàng (Subtle)",
            Self::Exciting => "Hào nhoáng & Thú vị (Exciting)",
            Self::Dynamic => "Nội dung Động (Dynamic Content)",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Transition {
    pub id: &'static str,
    pub label: &'static str,
    pub group: TransitionGroup,
    pub seconds: f64,
    pub direction: Option<&'static str>,
}

pub type Choices<const COUNT: usize> = [(&'static str, &'static str); COUNT];

pub const TRANSITION_WAYS: Choices<8> = [
    ("from-bottom", "Từ dưới lên"),
    ("from-left", "Từ bên trái"),
    ("from-right", "Từ bên phải"),
    ("from-top", "Từ trên xuống"),
    ("horizontal", "Theo chiều ngang"),
    ("vertical", "Theo chiều dọc"),
    ("in", "Hướng vào trong"),
    ("out", "Hướng ra ngoài"),
];

pub const MORPH_MODES: Choices<3> = [("objects", "Đối tượng (Objects)"), ("words", "Từ ngữ (Words)"), ("characters", "Ký tự (Characters)")];

pub const SOUNDS: Choices<13> = [
    ("none", "[Không có âm thanh]"),
    ("applause", "Tiếng vỗ tay (Applause)"),
    ("camera", "Tiếng máy ảnh (Camera)"),
    ("chime", "Tiếng chuông ngân (Chime)"),
    ("click", "Tiếng bấm chuột (Click)"),
    ("coin", "Tiếng đồng xu (Coin)"),
    ("drum", "Tiếng trống cuộn (Drum)"),
    ("laser", "Tia Laser (Laser)"),
    ("whoosh", "Tiếng vụt qua (Whoosh)"),
    ("wind", "Gió thổi (Wind)"),
    ("bomb", "Tiếng bom nổ (Bomb)"),
    ("typewriter", "Máy đánh chữ (Typewriter)"),
    ("voltage", "Xung điện (Voltage)"),
];

pub const ANIMATION_WAYS: Choices<12> = [
    ("bottom", "Từ dưới lên"),
    ("left", "Từ bên trái qua"),
    ("right", "Từ bên phải qua"),
    ("top", "Từ trên xuống"),
    ("bottom-left", "Từ góc dưới trái"),
    ("bottom-right", "Từ góc dưới phải"),
    ("top-left", "Từ góc trên trái"),
    ("top-right", "Từ góc trên phải"),
    ("horizontal", "Theo chiều ngang"),
    ("vertical", "Theo chiều dọc"),
    ("in", "Hướng vào trong"),
    ("out", "Hướng ra ngoài"),
];

pub const STARTS: Choices<3> = [("on-click", "Khi bấm chuột (On Click)"), ("with-previous", "Cùng với trước đó (With Previous)"), ("after-previous", "Sau trước đó (After Previous)")];

pub const AFTER_CHOICES: Choices<4> = [
    ("dont-dim", "Không làm mờ (Don't Dim)"),
    ("dim", "Đổi màu làm mờ (Dim to color)"),
    ("hide", "Ẩn sau khi hoạt hình (Hide After Animation)"),
    ("hide-on-next-click", "Ẩn ở lần bấm tiếp theo (Hide on Next Click)"),
];

pub const TEXT_MODES: Choices<4> = [("all", "Tất cả cùng một lúc (All at once)"), ("paragraph", "Theo từng đoạn / gạch đầu dòng (By Paragraph)"), ("word", "Theo từng từ (By word)"), ("letter", "Theo từng ký tự (By letter - Typewriter)")];

pub const REPEATS: Choices<8> = [
    ("", "(Không có)"),
    ("2", "2"),
    ("3", "3"),
    ("4", "4"),
    ("5", "5"),
    ("10", "10"),
    ("until-next-click", "Đến lần bấm chuột tiếp theo"),
    ("until-end-of-slide", "Đến hết trang chiếu"),
];

pub fn animation(kind: &str) -> Option<&'static Animation> {
    let kind = match kind {
        "fly-in-up" | "fly-in-left" => "fly-in",
        "bounce" => "bounce-in",
        _ => kind,
    };
    ANIMATIONS.iter().find(|animation| animation.id == kind)
}

pub fn old_direction(kind: &str) -> Option<&'static str> {
    match kind {
        "fly-in-left" => Some("left"),
        "fly-in-up" => Some("bottom"),
        _ => None,
    }
}

pub fn transition(kind: &str) -> Option<&'static Transition> {
    TRANSITIONS.iter().find(|transition| transition.id == kind)
}
