use super::page::{is_color, picked, YES_NO};
use crate::app::App;
use crate::desk::menus::{choice, Line};
use crate::desk::{choice_field, text_field, Form};
use crate::{Act, FormField, PopupRow};
use office_doc::{Atom, AtomKind, Position};
use serde_json::{json, Value};

const ALIGNS: [(&str, &str); 3] = [("Trái", "left"), ("Giữa", "center"), ("Phải", "right")];
const SIZES: [(&str, &str); 5] = [("80%", "80"), ("100%", "100"), ("125%", "125"), ("150%", "150"), ("200%", "200")];
const COLORS: [(&str, &str); 6] = [("Mặc định", ""), ("Đỏ", "#c00000"), ("Xanh dương", "#1f4e9c"), ("Xanh lá", "#107c41"), ("Tím", "#7030a0"), ("Cam", "#c55a11")];
const USUAL_SIZE: f64 = 100.0;
const NEW: &[Line] = &[Line::Do("Soạn công thức…", Act::DocForm, "equation")];
const FORMULAS: [(&str, &str); 94] = [
    ("Đại số", ""),
    ("Nghiệm phương trình bậc hai", r"x_{1,2}=\frac{-b\pm\sqrt{\Delta}}{2a},\quad \Delta=b^{2}-4ac"),
    ("Định lý Vi-ét", r"\begin{cases}x_1+x_2=-\dfrac{b}{a}\\x_1x_2=\dfrac{c}{a}\end{cases}"),
    ("Hằng đẳng thức bình phương", r"(a\pm b)^{2}=a^{2}\pm 2ab+b^{2}"),
    ("Hiệu hai bình phương", r"a^{2}-b^{2}=(a-b)(a+b)"),
    ("Lập phương của tổng", r"(a+b)^{3}=a^{3}+3a^{2}b+3ab^{2}+b^{3}"),
    ("Tổng hai lập phương", r"a^{3}+b^{3}=(a+b)(a^{2}-ab+b^{2})"),
    ("Nhị thức Newton", r"(a+b)^{n}=\sum_{k=0}^{n}\binom{n}{k}a^{n-k}b^{k}"),
    ("Cấp số cộng", r"u_n=u_1+(n-1)d,\quad S_n=\frac{n(u_1+u_n)}{2}"),
    ("Cấp số nhân", r"u_n=u_1q^{n-1},\quad S_n=u_1\frac{1-q^{n}}{1-q}"),
    ("Logarit", r"\log_a(xy)=\log_a x+\log_a y,\quad \log_a b=\frac{\ln b}{\ln a}"),
    ("Bất đẳng thức Cô-si", r"\frac{a+b}{2}\ge\sqrt{ab}\quad (a,b\ge 0)"),
    ("Bất đẳng thức Bunhiacốpxki", r"(a_1b_1+a_2b_2)^{2}\le(a_1^{2}+a_2^{2})(b_1^{2}+b_2^{2})"),
    ("Số phức dạng lượng giác", r"z=r(\cos\varphi+i\sin\varphi)=re^{i\varphi}"),
    ("Đẳng thức Euler", r"e^{i\pi}+1=0"),
    ("Hình học", ""),
    ("Định lý Pythagore", r"a^{2}+b^{2}=c^{2}"),
    ("Định lý côsin", r"a^{2}=b^{2}+c^{2}-2bc\cos A"),
    ("Định lý sin", r"\frac{a}{\sin A}=\frac{b}{\sin B}=\frac{c}{\sin C}=2R"),
    ("Diện tích tam giác", r"S=\frac{1}{2}ah_a=\frac{1}{2}bc\sin A=\sqrt{p(p-a)(p-b)(p-c)}"),
    ("Diện tích hình tròn", r"S=\pi r^{2},\quad C=2\pi r"),
    ("Thể tích khối cầu", r"V=\frac{4}{3}\pi r^{3},\quad S=4\pi r^{2}"),
    ("Thể tích khối chóp", r"V=\frac{1}{3}S_{\text{đáy}}\cdot h"),
    ("Thể tích khối trụ", r"V=\pi r^{2}h"),
    ("Tích vô hướng", r"\vec{a}\cdot\vec{b}=|\vec{a}|\,|\vec{b}|\cos(\vec{a},\vec{b})=x_1x_2+y_1y_2+z_1z_2"),
    ("Khoảng cách điểm tới mặt phẳng", r"d(M,(P))=\frac{|Ax_0+By_0+Cz_0+D|}{\sqrt{A^{2}+B^{2}+C^{2}}}"),
    ("Phương trình đường tròn", r"(x-a)^{2}+(y-b)^{2}=R^{2}"),
    ("Phương trình mặt cầu", r"(x-a)^{2}+(y-b)^{2}+(z-c)^{2}=R^{2}"),
    ("Lượng giác", ""),
    ("Hệ thức cơ bản", r"\sin^{2}x+\cos^{2}x=1,\quad 1+\tan^{2}x=\frac{1}{\cos^{2}x}"),
    ("Công thức cộng", r"\sin(a\pm b)=\sin a\cos b\pm\cos a\sin b"),
    ("Công thức nhân đôi", r"\sin 2x=2\sin x\cos x,\quad \cos 2x=\cos^{2}x-\sin^{2}x"),
    ("Hạ bậc", r"\cos^{2}x=\frac{1+\cos 2x}{2},\quad \sin^{2}x=\frac{1-\cos 2x}{2}"),
    ("Tổng thành tích", r"\cos a+\cos b=2\cos\frac{a+b}{2}\cos\frac{a-b}{2}"),
    ("Phương trình sin x = sin α", r"\sin x=\sin\alpha\Leftrightarrow\left[\begin{array}{l}x=\alpha+k2\pi\\x=\pi-\alpha+k2\pi\end{array}\right.\;(k\in\mathbb{Z})"),
    ("Giải tích", ""),
    ("Định nghĩa đạo hàm", r"f'(x_0)=\lim_{h\to 0}\frac{f(x_0+h)-f(x_0)}{h}"),
    ("Đạo hàm tích, thương", r"(uv)'=u'v+uv',\quad \left(\frac{u}{v}\right)'=\frac{u'v-uv'}{v^{2}}"),
    ("Đạo hàm hàm hợp", r"\frac{dy}{dx}=\frac{dy}{du}\cdot\frac{du}{dx}"),
    ("Giới hạn cơ bản", r"\lim_{x\to 0}\frac{\sin x}{x}=1,\quad \lim_{x\to\infty}\left(1+\frac{1}{x}\right)^{x}=e"),
    ("Công thức Newton–Leibniz", r"\int_{a}^{b}f(x)\,dx=F(b)-F(a)"),
    ("Tích phân từng phần", r"\int_{a}^{b}u\,dv=\left.uv\right|_{a}^{b}-\int_{a}^{b}v\,du"),
    ("Diện tích hình phẳng", r"S=\int_{a}^{b}|f(x)-g(x)|\,dx"),
    ("Thể tích khối tròn xoay", r"V=\pi\int_{a}^{b}f^{2}(x)\,dx"),
    ("Khai triển Taylor", r"f(x)=\sum_{n=0}^{\infty}\frac{f^{(n)}(a)}{n!}(x-a)^{n}"),
    ("Tích phân Gauss", r"\int_{-\infty}^{\infty}e^{-x^{2}}\,dx=\sqrt{\pi}"),
    ("Chuỗi Fourier", r"f(x)=\frac{a_0}{2}+\sum_{n=1}^{\infty}\left(a_n\cos nx+b_n\sin nx\right)"),
    ("Đại số tuyến tính", ""),
    ("Định thức 2×2", r"\begin{vmatrix}a & b\\c & d\end{vmatrix}=ad-bc"),
    ("Ma trận nghịch đảo 2×2", r"A^{-1}=\frac{1}{ad-bc}\begin{pmatrix}d & -b\\-c & a\end{pmatrix}"),
    ("Hệ phương trình tuyến tính", r"A\mathbf{x}=\mathbf{b}\iff\begin{pmatrix}a_{11} & a_{12}\\a_{21} & a_{22}\end{pmatrix}\begin{pmatrix}x_1\\x_2\end{pmatrix}=\begin{pmatrix}b_1\\b_2\end{pmatrix}"),
    ("Trị riêng", r"\det(A-\lambda I)=0"),
    ("Quy tắc Cramer", r"x_i=\frac{\det A_i}{\det A}"),
    ("Xác suất – thống kê", ""),
    ("Tổ hợp, chỉnh hợp", r"C_n^{k}=\frac{n!}{k!(n-k)!},\quad A_n^{k}=\frac{n!}{(n-k)!}"),
    ("Xác suất có điều kiện", r"P(A\mid B)=\frac{P(A\cap B)}{P(B)}"),
    ("Công thức Bayes", r"P(A\mid B)=\frac{P(B\mid A)\,P(A)}{P(B)}"),
    ("Phân phối nhị thức", r"P(X=k)=C_n^{k}p^{k}(1-p)^{n-k}"),
    ("Kỳ vọng, phương sai", r"E(X)=\sum_{i}x_ip_i,\quad V(X)=E(X^{2})-[E(X)]^{2}"),
    ("Trung bình mẫu", r"\bar{x}=\frac{1}{n}\sum_{i=1}^{n}x_i"),
    ("Độ lệch chuẩn mẫu", r"s=\sqrt{\frac{1}{n-1}\sum_{i=1}^{n}(x_i-\bar{x})^{2}}"),
    ("Phân phối chuẩn", r"f(x)=\frac{1}{\sigma\sqrt{2\pi}}e^{-\frac{(x-\mu)^{2}}{2\sigma^{2}}}"),
    ("Hệ số tương quan", r"r=\frac{\sum(x_i-\bar{x})(y_i-\bar{y})}{\sqrt{\sum(x_i-\bar{x})^{2}\sum(y_i-\bar{y})^{2}}}"),
    ("Vật lý", ""),
    ("Chuyển động biến đổi đều", r"v=v_0+at,\quad s=v_0t+\frac{1}{2}at^{2},\quad v^{2}-v_0^{2}=2as"),
    ("Định luật II Newton", r"\vec{F}=m\vec{a}"),
    ("Vạn vật hấp dẫn", r"F=G\frac{m_1m_2}{r^{2}}"),
    ("Động năng, thế năng", r"W_{\text{đ}}=\frac{1}{2}mv^{2},\quad W_t=mgh"),
    ("Định luật Ôm", r"I=\frac{U}{R},\quad P=UI=I^{2}R"),
    ("Định luật Coulomb", r"F=k\frac{|q_1q_2|}{\varepsilon r^{2}}"),
    ("Dao động điều hòa", r"x=A\cos(\omega t+\varphi),\quad \omega=\sqrt{\frac{k}{m}}"),
    ("Khí lý tưởng", r"pV=nRT"),
    ("Năng lượng – khối lượng", r"E=mc^{2}"),
    ("Phương trình Schrödinger", r"i\hbar\frac{\partial}{\partial t}\Psi=\hat{H}\Psi"),
    ("Phương trình Maxwell (Gauss)", r"\nabla\cdot\vec{E}=\frac{\rho}{\varepsilon_0}"),
    ("Hóa học", ""),
    ("Đốt cháy hiđro", r"\ce{2H2 + O2 -> 2H2O}"),
    ("Phản ứng thuận nghịch", r"\ce{N2 + 3H2 <=> 2NH3}"),
    ("Điều kiện phản ứng", r"\ce{CaCO3 ->[t^\circ] CaO + CO2 ^}"),
    ("Kết tủa", r"\ce{Ba^2+ + SO4^2- -> BaSO4 v}"),
    ("Điện li axit", r"\ce{H2SO4 -> 2H+ + SO4^2-}"),
    ("Este hóa", r"\ce{CH3COOH + C2H5OH <=>[H2SO4][t^\circ] CH3COOC2H5 + H2O}"),
    ("Ion và điện tích", r"\ce{Fe^3+ + 3OH- -> Fe(OH)3 v}"),
    ("Hằng số cân bằng", r"K_c=\frac{[\ce{NH3}]^{2}}{[\ce{N2}][\ce{H2}]^{3}}"),
    ("pH", r"\mathrm{pH}=-\log[\ce{H+}]"),
    ("Số mol", r"n=\frac{m}{M}=\frac{V}{22{,}4}=C_M\cdot V"),
    ("Kinh tế – tài chính", ""),
    ("Lãi đơn", r"A=P(1+rt)"),
    ("Lãi kép", r"A=P\left(1+\frac{r}{n}\right)^{nt}"),
    ("Giá trị hiện tại thuần", r"\mathrm{NPV}=\sum_{t=0}^{n}\frac{CF_t}{(1+r)^{t}}"),
    ("Trả góp đều hằng kỳ", r"PMT=P\frac{r(1+r)^{n}}{(1+r)^{n}-1}"),
    ("Tăng trưởng kép (CAGR)", r"\mathrm{CAGR}=\left(\frac{V_{\text{cuối}}}{V_{\text{đầu}}}\right)^{1/n}-1"),
    ("Điểm hòa vốn", r"Q_{hv}=\frac{F}{p-v}"),
    ("Tỷ suất lợi nhuận", r"\mathrm{ROI}=\frac{\text{Lợi nhuận}}{\text{Vốn đầu tư}}\times 100\%"),
];

type Choices = [(&'static str, &'static str)];

struct Kept {
    size: String,
    color: String,
}

fn kept_value<'a>(field: &FormField, choices: &'a Choices, now: &'a str) -> &'a str {
    let at = usize::try_from(field.picked).unwrap_or_default();
    let is_listed = choices.iter().any(|(_, id)| *id == now);
    let at = if is_listed { Some(at) } else { at.checked_sub(1) };
    at.and_then(|at| choices.get(at)).map_or(now, |choice| choice.1)
}

fn attrs_of(fields: &[FormField], kept: &Kept) -> Value {
    let is_on = |at: usize| !picked(&fields[at], &YES_NO).is_empty();
    let size = kept_value(&fields[4], &SIZES, &kept.size).parse::<f64>().unwrap_or(USUAL_SIZE);
    json!({
        "latex": fields[0].value.trim(),
        "display": is_on(1),
        "align": picked(&fields[2], &ALIGNS),
        "numbered": is_on(1) && is_on(3),
        "size": size.round() as i64,
        "color": kept_value(&fields[5], &COLORS, &kept.color),
        "boxed": is_on(6),
    })
}

impl App {
    pub(super) fn equation_rows(&self) -> Vec<PopupRow> {
        let ready = FORMULAS.iter().flat_map(|(label, latex)| {
            if latex.is_empty() {
                return self.doc_lines(&[Line::Title(label)]);
            }
            vec![choice(&self.text.t(label), Act::DocAdd, &format!("equation|{}", json!({ "latex": latex, "display": true })), false)]
        });
        self.doc_lines(NEW).into_iter().chain(ready).collect()
    }

    fn kept_choice(&self, label: &str, choices: &'static Choices, now: &str) -> FormField {
        if choices.iter().any(|(_, id)| *id == now) {
            return self.page_choice(label, choices, now);
        }
        choice_field(label, std::iter::once(now.into()).chain(choices.iter().map(|(label, _)| self.text.t(label).into())).collect())
    }

    pub(super) fn ask_equation(&self, now: Option<(Position, &Atom)>) {
        let fresh = Atom::of(AtomKind::Equation, &json!({ "display": true }));
        let shown = now.as_ref().map_or(&fresh, |now| now.1).equation();
        let color = now.as_ref().map(|now| now.1.word("color")).filter(|color| is_color(color)).unwrap_or_default();
        let kept = Kept { size: shown.size.to_string(), color };
        let yes = |on: bool| YES_NO[usize::from(on)].1;
        let fields = vec![
            text_field("Công thức LaTeX", &shown.latex),
            self.page_choice("Riêng một dòng", &YES_NO, yes(shown.display)),
            self.page_choice("Căn lề", &ALIGNS, &shown.align),
            self.page_choice("Đánh số phương trình ở lề phải", &YES_NO, yes(shown.numbered)),
            self.kept_choice("Cỡ chữ", &SIZES, &kept.size),
            self.kept_choice("Màu", &COLORS, &kept.color),
            self.page_choice("Đóng khung công thức", &YES_NO, yes(shown.boxed)),
        ];
        let place = now.map(|now| now.0);
        let (title, agree) = if place.is_some() { ("Sửa công thức", "Lưu") } else { ("Trình soạn công thức", "Chèn") };
        self.ask_form(Form {
            title: title.into(),
            text: String::new(),
            agree,
            fields,
            submit: Box::new(move |app, fields| {
                if fields[0].value.trim().is_empty() {
                    return Err(app.text.t("Nhập công thức trước."));
                }
                let (place, attrs) = (place.clone(), attrs_of(fields, &kept));
                Ok(Box::new(move |app| app.put_atom(AtomKind::Equation, place.as_ref(), attrs)))
            }),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use office_paint::{Color, Fonts};

    #[test]
    fn every_ready_formula_can_be_drawn() {
        let mut fonts = Fonts::new();
        for (label, latex) in FORMULAS.iter().filter(|formula| !formula.1.is_empty()) {
            assert!(fonts.math(latex, (16.0, Color::BLACK), 1.0).is_some(), "{label}: {latex}");
        }
    }

    #[test]
    fn a_size_outside_the_list_is_kept() {
        let field = |picked: i32| FormField { picked, ..FormField::default() };
        assert_eq!((kept_value(&field(0), &SIZES, "110"), kept_value(&field(1), &SIZES, "110"), kept_value(&field(1), &SIZES, "80")), ("110", "80", "100"));
    }
}
