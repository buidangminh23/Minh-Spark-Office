use super::effects::{half, Behaviour, Request, Writer};
use crate::js;

const ACCENT: &str = "<a:schemeClr val=\"accent2\"/>";
const FOREVER: &str = "dur=\"indefinite\"";
const CHILD: &str = " override=\"childStyle\"";
const TURN: f64 = 360.0;
const ANGLE: f64 = 60_000.0;
const PERCENT: u32 = 1000;
const TEETER: [f64; 5] = [2.0, -4.0, 4.0, -4.0, 2.0];
const SHIFTS: [(&str, u32, &str); 6] = [
    ("complementary-color", 21, "h=\"7200000\" s=\"0\" l=\"0\""),
    ("complementary-color-2", 22, "h=\"-7200000\" s=\"0\" l=\"0\""),
    ("contrasting-color", 23, "h=\"10842353\" s=\"0\" l=\"0\""),
    ("darken", 24, "h=\"0\" s=\"-12549\" l=\"-25098\""),
    ("desaturate", 25, "h=\"0\" s=\"-70588\" l=\"0\""),
    ("lighten", 30, "h=\"0\" s=\"12549\" l=\"25098\""),
];

type Emphasis = (u32, u32, String);

impl Writer<'_> {
    fn recolour(&mut self, attribute: &str, timing: &str) -> String {
        format!("<p:animClr clrSpc=\"rgb\" dir=\"cw\">{}<p:to>{ACCENT}</p:to></p:animClr>", self.behaviour(&Behaviour::on(timing, attribute)))
    }

    fn filled(&mut self, timing: &str, switched: bool) -> String {
        let solid = self.set(&Behaviour::on(timing, "fill.type"), "solid");
        if switched { solid + &self.set(&Behaviour::on(timing, "fill.on"), "true") } else { solid }
    }

    fn shift(&mut self, change: &str, timing: &str) -> String {
        let colors: String = ["style.color", "fillcolor", "stroke.color"].iter().map(|attribute| format!("<p:animClr clrSpc=\"hsl\" dir=\"cw\">{}<p:by><p:hsl {change}/></p:by></p:animClr>", self.behaviour(&Behaviour::on(timing, attribute)))).collect();
        colors + &self.filled(timing, false)
    }

    fn scale(&mut self, percent: u32, timing: &str) -> String {
        let by = percent * PERCENT;
        format!("<p:animScale>{}<p:by x=\"{by}\" y=\"{by}\"/></p:animScale>", self.behaviour(&Behaviour::on(timing, "")))
    }

    fn rotate(&mut self, degrees: f64, timing: &str, delay: Option<f64>) -> String {
        format!("<p:animRot by=\"{}\">{}</p:animRot>", degrees * ANGLE, self.behaviour(&Behaviour { delay, ..Behaviour::on(timing, "r") }))
    }

    fn flash(&mut self, attribute: &str, timing: &str, keys: &[(u32, &str)]) -> String {
        let extra = if attribute == "style.visibility" { "" } else { CHILD };
        let own = self.behaviour(&Behaviour { extra, ..Behaviour::on(timing, attribute) });
        let keys: String = keys.iter().map(|(time, value)| format!("<p:tav tm=\"{time}\"><p:val><p:strVal val=\"{value}\"/></p:val></p:tav>")).collect();
        format!("<p:anim calcmode=\"discrete\" valueType=\"str\">{own}<p:tavLst>{keys}</p:tavLst></p:anim>")
    }

    fn both_colours(&mut self, timing: &str, switched: bool) -> String {
        self.recolour("style.color", timing) + &self.recolour("fillcolor", timing) + &self.filled(timing, switched)
    }

    fn see_through(&mut self) -> String {
        let set = self.set(&Behaviour::on(FOREVER, "style.opacity"), "0.5");
        let own = self.behaviour(&Behaviour { extra: " rctx=\"IE\"", ..Behaviour::on(FOREVER, "") });
        format!("{set}<p:animEffect filter=\"image\" prLst=\"opacity: 0.5\">{own}</p:animEffect>")
    }

    fn pulse(&mut self, duration: f64, back: &str) -> String {
        let own = self.behaviour(&Behaviour::on(&format!("dur=\"{duration}\" tmFilter=\"0, 0; .2, .5; .8, .5; 1, 0\""), ""));
        format!("<p:animEffect transition=\"out\" filter=\"fade\">{own}</p:animEffect>{}", self.scale(105, back))
    }

    fn teeter(&mut self, duration: f64) -> String {
        let part = js::round(duration / TEETER.len() as f64).max(1.0);
        let timing = format!("dur=\"{part}\" fill=\"hold\"");
        TEETER.iter().enumerate().map(|(index, degrees)| self.rotate(*degrees, &timing, Some(index as f64 * part))).collect()
    }

    fn grown_text(&mut self, timing: &str) -> String {
        let own = self.behaviour(&Behaviour { extra: CHILD, ..Behaviour::on(timing, "style.fontSize") });
        format!("<p:anim to=\"1.5\" calcmode=\"lin\" valueType=\"num\">{own}</p:anim>")
    }

    pub fn emphasis(&mut self, request: &Request) -> Emphasis {
        let hold = &format!("dur=\"{}\" fill=\"hold\"", request.duration);
        let back = &format!("dur=\"{}\" autoRev=\"1\" fill=\"hold\"", half(request.duration));
        if let Some((_, preset, change)) = SHIFTS.iter().find(|(name, _, _)| *name == request.kind) {
            return (*preset, 0, self.shift(change, hold));
        }
        let child = |attribute| Behaviour { extra: CHILD, ..Behaviour::on(hold, attribute) };
        match request.kind {
            "fill-color" => (1, 2, self.recolour("fillcolor", hold) + &self.filled(hold, true)),
            "font-color" => (3, 2, self.recolour("style.color", hold)),
            "grow-shrink" => (6, 0, self.scale(150, hold)),
            "line-color" => (7, 2, self.recolour("stroke.color", hold) + &self.set(&Behaviour::on(hold, "stroke.on"), "true")),
            "spin" => (8, 0, self.rotate(if request.direction == Some("left") { -TURN } else { TURN }, hold, None)),
            "transparency" => (9, 0, self.see_through()),
            "bold-flash" => (10, 0, self.flash("style.fontWeight", hold, &[(0, "normal"), (50_000, "bold"), (60_000, "normal"), (100_000, "normal")])),
            "bold-reveal" => (15, 0, self.set(&Behaviour { timing: FOREVER, ..child("style.fontWeight") }, "bold")),
            "brush-color" => (16, 0, self.set(&child("style.color"), ACCENT) + &self.set(&Behaviour::on(hold, "fillcolor"), ACCENT) + &self.filled(hold, false)),
            "underline" => (18, 0, self.set(&child("style.textDecorationUnderline"), "true")),
            "object-color" => (19, 0, self.both_colours(hold, true)),
            "color-pulse" => (27, 0, self.both_colours(back, true)),
            "grow-with-color" => (28, 0, self.both_colours(hold, false) + &self.grown_text(hold)),
            "teeter" => (32, 0, self.teeter(request.duration)),
            "blink" => (35, 0, self.flash("style.visibility", hold, &[(0, "hidden"), (50_000, "visible")])),
            _ => (26, 0, self.pulse(request.duration, back)),
        }
    }
}
