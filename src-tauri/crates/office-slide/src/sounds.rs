use std::f64::consts::TAU;

const RATE: u32 = 44_100;
const PEAK: f64 = 32_767.0;
const HEADER: usize = 44;
const FORMAT_SIZE: u32 = 16;
const SAMPLE_BYTES: u16 = 2;
const SAMPLE_BITS: u16 = 16;
const USUAL_PERIOD: f64 = 0.6;
const NOISE_SECONDS: f64 = 0.4;
const NOISE_SEED: u32 = 0x9E37_79B9;
const LOW_PASS_Q: f64 = 1.122;

const PERIODS: [(&str, f64); 9] = [("click", 0.12), ("chime", 0.9), ("camera", 0.2), ("coin", 0.45), ("drum", 0.35), ("laser", 0.3), ("bomb", 0.6), ("typewriter", 0.12), ("voltage", 0.3)];

#[derive(Clone, Copy)]
enum Shape {
    Sine,
    Triangle,
    Square,
    Saw,
}

#[derive(Clone, Copy)]
enum Glide {
    Straight(f64),
    Curved(f64),
    Jump(f64),
}

#[derive(Clone, Copy)]
struct Tone {
    shape: Shape,
    starts: f64,
    seconds: f64,
    pitch: (f64, f64, Glide),
    loudness: (f64, f64, Glide),
}

impl Glide {
    fn at(self, (from, to): (f64, f64), time: f64) -> f64 {
        match self {
            Self::Straight(seconds) => from + (to - from) * (time / seconds).min(1.0),
            Self::Curved(seconds) => from * (to / from).powf((time / seconds).min(1.0)),
            Self::Jump(seconds) => if time < seconds { from } else { to },
        }
    }
}

impl Shape {
    fn at(self, turn: f64) -> f64 {
        match self {
            Self::Sine => (turn * TAU).sin(),
            Self::Triangle => 1.0 - 4.0 * ((turn + 0.25).fract() - 0.5).abs(),
            Self::Square => if turn.fract() < 0.5 { 1.0 } else { -1.0 },
            Self::Saw => 2.0 * (turn + 0.5).fract() - 1.0,
        }
    }
}

const fn steady(shape: Shape, starts: f64, pitch: f64, (from, to, seconds): (f64, f64, f64)) -> Tone {
    Tone { shape, starts, seconds, pitch: (pitch, pitch, Glide::Straight(seconds)), loudness: (from, to, Glide::Curved(seconds)) }
}

const fn swept(shape: Shape, seconds: f64, pitch: (f64, f64, Glide), loudness: (f64, f64, Glide)) -> Tone {
    Tone { shape, starts: 0.0, seconds, pitch, loudness }
}

fn tones(sound: &str) -> Vec<Tone> {
    use Shape::{Saw, Sine, Square, Triangle};
    use Glide::{Curved, Jump, Straight};
    match sound {
        "click" => vec![swept(Triangle, 0.05, (800.0, 100.0, Curved(0.05)), (0.3, 0.01, Straight(0.05)))],
        "chime" => [523.25, 659.25, 783.99, 1046.5].iter().enumerate().map(|(index, pitch)| steady(Sine, index as f64 * 0.08, *pitch, (0.2, 0.001, 0.6))).collect(),
        "camera" => vec![steady(Square, 0.0, 1200.0, (0.15, 0.01, 0.03)), steady(Square, 0.06, 1200.0, (0.15, 0.01, 0.03))],
        "coin" => vec![swept(Sine, 0.4, (987.77, 1318.51, Jump(0.08)), (0.25, 0.001, Curved(0.4)))],
        "drum" => vec![swept(Sine, 0.3, (160.0, 40.0, Curved(0.3)), (0.5, 0.01, Curved(0.3)))],
        "laser" => vec![swept(Saw, 0.25, (1600.0, 80.0, Curved(0.25)), (0.3, 0.01, Straight(0.25)))],
        "bomb" => vec![swept(Saw, 0.5, (120.0, 20.0, Curved(0.5)), (0.6, 0.01, Curved(0.5)))],
        "typewriter" => vec![steady(Square, 0.0, 2200.0, (0.2, 0.001, 0.04))],
        "voltage" => vec![swept(Saw, 0.2, (150.0, 600.0, Straight(0.15)), (0.25, 0.01, Curved(0.2)))],
        "ding" => vec![steady(Sine, 0.0, 1760.0, (0.35, 0.001, 0.8))],
        "fanfare" => [261.63, 329.63, 392.0, 523.25].iter().enumerate().map(|(index, pitch)| steady(Saw, index as f64 * 0.12, *pitch, (0.2, 0.001, 0.5))).collect(),
        _ => Vec::new(),
    }
}

fn count(seconds: f64) -> usize {
    (seconds * f64::from(RATE)).round() as usize
}

fn mixed(tones: &[Tone]) -> Vec<f64> {
    let length = tones.iter().map(|tone| tone.starts + tone.seconds).fold(0.0, f64::max);
    let mut samples = vec![0.0; count(length)];
    for tone in tones {
        let mut turn = 0.0;
        for (index, sample) in samples.iter_mut().skip(count(tone.starts)).take(count(tone.seconds)).enumerate() {
            let time = index as f64 / f64::from(RATE);
            *sample += tone.shape.at(turn) * tone.loudness.2.at((tone.loudness.0, tone.loudness.1), time);
            turn += tone.pitch.2.at((tone.pitch.0, tone.pitch.1), time) / f64::from(RATE);
        }
    }
    samples
}

fn filtered(samples: impl Iterator<Item = f64>, (middle, is_low, q): (f64, bool, f64)) -> Vec<f64> {
    let (sin, cos) = (TAU * middle / f64::from(RATE)).sin_cos();
    let alpha = sin / (2.0 * q);
    let whole = 1.0 + alpha;
    let [b0, b1, b2] = if is_low { [(1.0 - cos) / 2.0, 1.0 - cos, (1.0 - cos) / 2.0] } else { [alpha, 0.0, -alpha] };
    let ((mut x1, mut x2), (mut y1, mut y2)) = ((0.0, 0.0), (0.0, 0.0));
    let pass = |x: f64| {
        let y = (b0 * x + b1 * x1 + b2 * x2 + 2.0 * cos * y1 - (1.0 - alpha) * y2) / whole;
        (x2, x1, y2, y1) = (x1, x, y1, y);
        y
    };
    samples.map(pass).collect()
}

fn rushing(is_wind: bool) -> Vec<f64> {
    let mut state = NOISE_SEED;
    let noise = std::iter::repeat_with(move || {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        f64::from(state) / f64::from(u32::MAX) * 2.0 - 1.0
    });
    let filter = if is_wind { (400.0, true, LOW_PASS_Q) } else { (900.0, false, 1.0) };
    let fade = |(index, sample): (usize, f64)| sample * Glide::Curved(0.38).at((0.2, 0.01), index as f64 / f64::from(RATE));
    filtered(noise.take(count(NOISE_SECONDS)), filter).into_iter().enumerate().map(fade).collect()
}

fn wave(samples: &[f64]) -> Vec<u8> {
    let size = samples.len() as u32 * u32::from(SAMPLE_BYTES);
    let mut bytes = Vec::with_capacity(HEADER + size as usize);
    bytes.extend(b"RIFF");
    bytes.extend((size + HEADER as u32 - 8).to_le_bytes());
    bytes.extend(b"WAVEfmt ");
    bytes.extend(FORMAT_SIZE.to_le_bytes());
    bytes.extend([1_u16, 1].iter().flat_map(|part| part.to_le_bytes()));
    bytes.extend([RATE, RATE * u32::from(SAMPLE_BYTES)].iter().flat_map(|part| part.to_le_bytes()));
    bytes.extend([SAMPLE_BYTES, SAMPLE_BITS].iter().flat_map(|part| part.to_le_bytes()));
    bytes.extend(b"data");
    bytes.extend(size.to_le_bytes());
    bytes.extend(samples.iter().flat_map(|sample| ((sample.clamp(-1.0, 1.0) * PEAK).round() as i16).to_le_bytes()));
    bytes
}

pub fn sound_wave(sound: &str, loops: bool) -> Option<Vec<u8>> {
    let mut samples = match sound {
        "whoosh" | "applause" => rushing(false),
        "wind" => rushing(true),
        _ => mixed(&tones(sound)),
    };
    if samples.is_empty() {
        return None;
    }
    if loops {
        let period = PERIODS.iter().find(|(name, _)| *name == sound).map_or(USUAL_PERIOD, |(_, period)| *period);
        samples.resize(count(period).max(samples.len()), 0.0);
    }
    Some(wave(&samples))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::SOUNDS;

    fn samples(sound: &str, loops: bool) -> Vec<i16> {
        sound_wave(sound, loops).unwrap()[HEADER..].as_chunks::<2>().0.iter().map(|pair| i16::from_le_bytes(*pair)).collect()
    }

    fn crossings(samples: &[i16]) -> usize {
        samples.windows(2).filter(|pair| (pair[0] < 0) != (pair[1] < 0)).count()
    }

    #[test]
    fn every_listed_sound_can_be_heard() {
        for (sound, _) in SOUNDS.iter().filter(|(sound, _)| *sound != "none") {
            let loudest = samples(sound, false).iter().map(|sample| sample.unsigned_abs()).max().unwrap();
            assert!((500..32_767).contains(&loudest), "{sound}: {loudest}");
        }
        assert!(sound_wave("none", false).is_none() && sound_wave("unknown", true).is_none());
    }

    #[test]
    fn the_sounds_of_the_speaker_last_as_long_as_on_the_web() {
        assert_eq!((samples("ding", false).len(), samples("fanfare", false).len()), (35_280, 37_926));
        assert!((2_815..=2_817).contains(&crossings(&samples("ding", false))));
    }

    #[test]
    fn the_file_says_how_long_it_is() {
        let bytes = sound_wave("coin", false).unwrap();
        assert_eq!((&bytes[..4], &bytes[8..16], &bytes[36..40]), (&b"RIFF"[..], &b"WAVEfmt "[..], &b"data"[..]));
        assert_eq!(u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize, bytes.len() - 8);
        assert_eq!(u32::from_le_bytes(bytes[40..44].try_into().unwrap()) as usize, bytes.len() - HEADER);
        assert_eq!(samples("coin", false).len(), 17_640);
    }

    #[test]
    fn pitches_follow_the_recipe() {
        let coin = samples("coin", false);
        assert!((156..=160).contains(&crossings(&coin[..3_528])), "{}", crossings(&coin[..3_528]));
        let drum = samples("drum", false);
        assert!(crossings(&drum[..4_410]) > crossings(&drum[8_820..13_230]));
        assert!(drum[..2_000].iter().max() > drum[11_000..].iter().max());
    }

    #[test]
    fn a_loop_rests_until_its_period_is_over() {
        let (once, looped) = (samples("drum", false), samples("drum", true));
        assert_eq!((once.len(), looped.len()), (13_230, 15_435));
        assert!(looped[..once.len()] == once[..] && looped[once.len()..].iter().all(|sample| *sample == 0));
        assert_eq!(samples("wind", true).len(), 26_460);
    }
}
