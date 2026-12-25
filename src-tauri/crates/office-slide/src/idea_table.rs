use crate::element::Frame;
use crate::ideas::{Idea, MediaPlace, Part, Words};

const fn part(words: Words, json: &'static str) -> Part {
    Part { words, json }
}

const fn place(x: f64, width: f64, y: f64, height: f64, over: usize) -> Option<MediaPlace> {
    Some(MediaPlace { frame: Frame { x, y, width, height }, over })
}

pub static IDEAS: [Idea; 6] = [
    Idea {
        title: "Lưới 3 Thẻ Hiện Đại",
        category: "Thẻ bài",
        background: "#F8FAFC",
        media: place(66.0, 26.0, 28.0, 58.0, 3),
        parts: &[
            part(Words::Title, r##"{"id":"title","type":"text","x":8,"y":8,"width":84,"height":14,"text":"Tiêu đề bài thuyết trình","fontSize":32,"fontWeight":"700","color":"#0F172A","textAlign":"left","isTitle":true}"##),
            part(Words::Body(0, "01\n\n"), r##"{"id":"card","type":"shape","shapeType":"rectangle","x":8,"y":28,"width":26,"height":58,"fill":"#FFFFFF","stroke":"#0284C7","strokeWidth":2,"borderRadius":12,"shapeShadow":true,"shadowColor":"rgba(0,0,0,0.08)","shadowBlur":16,"text":"Chiến lược phát triển cốt lõi","fontSize":16,"fontWeight":"600","color":"#1E293B","textAlign":"center","verticalAlign":"middle","padding":16}"##),
            part(Words::Body(1, "02\n\n"), r##"{"id":"card","type":"shape","shapeType":"rectangle","x":37,"y":28,"width":26,"height":58,"fill":"#FFFFFF","stroke":"#059669","strokeWidth":2,"borderRadius":12,"shapeShadow":true,"shadowColor":"rgba(0,0,0,0.08)","shadowBlur":16,"text":"Mở rộng quy mô người dùng","fontSize":16,"fontWeight":"600","color":"#1E293B","textAlign":"center","verticalAlign":"middle","padding":16}"##),
            part(Words::Body(2, "03\n\n"), r##"{"id":"card","type":"shape","shapeType":"rectangle","x":66,"y":28,"width":26,"height":58,"fill":"#FFFFFF","stroke":"#7C3AED","strokeWidth":2,"borderRadius":12,"shapeShadow":true,"shadowColor":"rgba(0,0,0,0.08)","shadowBlur":16,"text":"Tối ưu hóa biên lợi nhuận","fontSize":16,"fontWeight":"600","color":"#1E293B","textAlign":"center","verticalAlign":"middle","padding":16}"##),
        ],
    },
    Idea {
        title: "Chia Cột Đối Xứng (Visual Split)",
        category: "Đối xứng",
        background: "#FFFFFF",
        media: place(52.0, 40.0, 15.0, 70.0, 2),
        parts: &[
            part(Words::Title, r##"{"id":"title","type":"text","x":8,"y":20,"width":40,"height":30,"text":"Tiêu đề bài thuyết trình","fontSize":36,"fontWeight":"800","color":"#0F172A","textAlign":"left","isTitle":true}"##),
            part(Words::Body(0, ""), r##"{"id":"sub","type":"text","x":8,"y":52,"width":40,"height":25,"text":"Tập trung vào những giải pháp đột phá và tạo ra giá trị bền vững cho toàn hệ sinh thái doanh nghiệp.","fontSize":18,"color":"#475569","textAlign":"left"}"##),
            part(Words::Body(1, ""), r##"{"id":"card-right","type":"shape","shapeType":"rectangle","x":52,"y":15,"width":40,"height":70,"fill":"#0F172A","stroke":"#D83B01","strokeWidth":3,"borderRadius":16,"shapeShadow":true,"shadowColor":"rgba(15, 23, 42, 0.25)","shadowBlur":24,"text":"ĐIỂM NHẤN CHIẾN LƯỢC\n\n✓ Tăng trưởng thần tốc\n✓ Ứng dụng AI thông minh\n✓ Dẫn đầu trải nghiệm người dùng","fontSize":18,"fontWeight":"600","color":"#F8FAFC","textAlign":"left","verticalAlign":"middle","padding":24}"##),
        ],
    },
    Idea {
        title: "Chỉ Số Nổi Bật (Big Stats Highlight)",
        category: "Số liệu",
        background: "#F1F5F9",
        media: None,
        parts: &[
            part(Words::Title, r##"{"id":"title","type":"text","x":10,"y":12,"width":80,"height":16,"text":"Tiêu đề bài thuyết trình","fontSize":32,"fontWeight":"800","color":"#0F172A","textAlign":"center","isTitle":true}"##),
            part(Words::Own, r##"{"id":"stat-box","type":"shape","shapeType":"rectangle","x":10,"y":35,"width":24,"height":45,"fill":"#FFFFFF","stroke":"#E2E8F0","strokeWidth":1,"borderRadius":12,"shapeShadow":true,"shadowColor":"rgba(0,0,0,0.06)","shadowBlur":12}"##),
            part(Words::Own, r##"{"id":"stat-num","type":"text","x":10,"y":42,"width":24,"height":16,"text":"150 TỶ","fontSize":36,"fontWeight":"800","color":"#D83B01","textAlign":"center"}"##),
            part(Words::Own, r##"{"id":"stat-lbl","type":"text","x":11,"y":58,"width":22,"height":16,"text":"Doanh thu kế hoạch năm","fontSize":14,"fontWeight":"normal","color":"#64748B","textAlign":"center"}"##),
            part(Words::Own, r##"{"id":"stat-box","type":"shape","shapeType":"rectangle","x":38,"y":35,"width":24,"height":45,"fill":"#FFFFFF","stroke":"#E2E8F0","strokeWidth":1,"borderRadius":12,"shapeShadow":true,"shadowColor":"rgba(0,0,0,0.06)","shadowBlur":12}"##),
            part(Words::Own, r##"{"id":"stat-num","type":"text","x":38,"y":42,"width":24,"height":16,"text":"+240%","fontSize":36,"fontWeight":"800","color":"#059669","textAlign":"center"}"##),
            part(Words::Own, r##"{"id":"stat-lbl","type":"text","x":39,"y":58,"width":22,"height":16,"text":"Tăng trưởng so với cùng kỳ","fontSize":14,"fontWeight":"normal","color":"#64748B","textAlign":"center"}"##),
            part(Words::Own, r##"{"id":"stat-box","type":"shape","shapeType":"rectangle","x":66,"y":35,"width":24,"height":45,"fill":"#FFFFFF","stroke":"#E2E8F0","strokeWidth":1,"borderRadius":12,"shapeShadow":true,"shadowColor":"rgba(0,0,0,0.06)","shadowBlur":12}"##),
            part(Words::Own, r##"{"id":"stat-num","type":"text","x":66,"y":42,"width":24,"height":16,"text":"500K+","fontSize":36,"fontWeight":"800","color":"#0284C7","textAlign":"center"}"##),
            part(Words::Own, r##"{"id":"stat-lbl","type":"text","x":67,"y":58,"width":22,"height":16,"text":"Người dùng tin cậy","fontSize":14,"fontWeight":"normal","color":"#64748B","textAlign":"center"}"##),
        ],
    },
    Idea {
        title: "Quy Trình 4 Bước (Process Steps)",
        category: "Quy trình",
        background: "#F8FAFC",
        media: place(72.5, 20.0, 35.0, 48.0, 4),
        parts: &[
            part(Words::Title, r##"{"id":"title","type":"text","x":8,"y":10,"width":84,"height":14,"text":"Tiêu đề bài thuyết trình","fontSize":30,"fontWeight":"700","color":"#0F172A","isTitle":true}"##),
            part(Words::Body(0, "BƯỚC 1\n\n"), r##"{"id":"step-card","type":"shape","shapeType":"rectangle","x":8.0,"y":35,"width":20,"height":48,"fill":"#FFFFFF","stroke":"#0284C7","strokeWidth":2,"borderRadius":8,"shapeShadow":true,"shadowColor":"rgba(0,0,0,0.06)","shadowBlur":10,"text":"Ý TƯỞNG\n\nTriển khai các tiêu chuẩn nghiệm thu nghiêm ngặt","fontSize":14,"fontWeight":"600","color":"#334155","textAlign":"center","verticalAlign":"middle","padding":12}"##),
            part(Words::Body(1, "BƯỚC 2\n\n"), r##"{"id":"step-card","type":"shape","shapeType":"rectangle","x":29.5,"y":35,"width":20,"height":48,"fill":"#FFFFFF","stroke":"#0D9488","strokeWidth":2,"borderRadius":8,"shapeShadow":true,"shadowColor":"rgba(0,0,0,0.06)","shadowBlur":10,"text":"THIẾT KẾ\n\nTriển khai các tiêu chuẩn nghiệm thu nghiêm ngặt","fontSize":14,"fontWeight":"600","color":"#334155","textAlign":"center","verticalAlign":"middle","padding":12}"##),
            part(Words::Body(2, "BƯỚC 3\n\n"), r##"{"id":"step-card","type":"shape","shapeType":"rectangle","x":51.0,"y":35,"width":20,"height":48,"fill":"#FFFFFF","stroke":"#F59E0B","strokeWidth":2,"borderRadius":8,"shapeShadow":true,"shadowColor":"rgba(0,0,0,0.06)","shadowBlur":10,"text":"SẢN XUẤT\n\nTriển khai các tiêu chuẩn nghiệm thu nghiêm ngặt","fontSize":14,"fontWeight":"600","color":"#334155","textAlign":"center","verticalAlign":"middle","padding":12}"##),
            part(Words::Body(3, "BƯỚC 4\n\n"), r##"{"id":"step-card","type":"shape","shapeType":"rectangle","x":72.5,"y":35,"width":20,"height":48,"fill":"#FFFFFF","stroke":"#107C41","strokeWidth":2,"borderRadius":8,"shapeShadow":true,"shadowColor":"rgba(0,0,0,0.06)","shadowBlur":10,"text":"BÀN GIAO\n\nTriển khai các tiêu chuẩn nghiệm thu nghiêm ngặt","fontSize":14,"fontWeight":"600","color":"#334155","textAlign":"center","verticalAlign":"middle","padding":12}"##),
        ],
    },
    Idea {
        title: "Tối Giản Cao Cấp (Dark Minimalist)",
        category: "Dark Mode",
        background: "#0B1329",
        media: None,
        parts: &[
            part(Words::Title, r##"{"id":"title","type":"text","x":10,"y":20,"width":80,"height":20,"text":"Tiêu đề bài thuyết trình","fontSize":40,"fontWeight":"800","color":"#F8FAFC","textAlign":"center","isTitle":true}"##),
            part(Words::Body(0, ""), r##"{"id":"sub","type":"text","x":15,"y":42,"width":70,"height":35,"text":"KIẾN TẠO TƯƠNG LAI BẰNG NHỮNG BƯỚC ĐI VỮNG CHẮC\n\nTrải nghiệm văn phòng số hiện đại, bảo mật và tốc độ vượt bậc","fontSize":18,"color":"#F59E0B","textAlign":"center","lineHeight":1.6}"##),
        ],
    },
    Idea {
        title: "So Sánh 2 Cột (Comparison Deck)",
        category: "So sánh",
        background: "#FFFFFF",
        media: None,
        parts: &[
            part(Words::Title, r##"{"id":"title","type":"text","x":8,"y":8,"width":84,"height":14,"text":"Tiêu đề bài thuyết trình","fontSize":30,"fontWeight":"700","color":"#0F172A","isTitle":true}"##),
            part(Words::Body(0, ""), r##"{"id":"col1","type":"shape","shapeType":"rectangle","x":8,"y":25,"width":40,"height":65,"fill":"#FEF2F2","stroke":"#EF4444","strokeWidth":2,"borderRadius":12,"text":"HIỆN TRẠNG (BEFORE)\n\n• Quy trình thủ công mất thời gian\n• Rủi ro thất lạc số liệu\n• Chi phí vận hành tốn kém","fontSize":16,"fontWeight":"600","color":"#991B1B","textAlign":"left","verticalAlign":"top","padding":20}"##),
            part(Words::Body(1, ""), r##"{"id":"col2","type":"shape","shapeType":"rectangle","x":52,"y":25,"width":40,"height":65,"fill":"#F0FDF4","stroke":"#107C41","strokeWidth":2,"borderRadius":12,"text":"GIẢI PHÁP OFFICE 23 (AFTER)\n\n• Tự động hóa 100% bằng AI\n• Đồng bộ thời gian thực bảo mật\n• Tối ưu 70% ngân sách","fontSize":16,"fontWeight":"600","color":"#065F46","textAlign":"left","verticalAlign":"top","padding":20}"##),
        ],
    },
];
