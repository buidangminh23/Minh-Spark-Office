use super::Reader;
use crate::app::{on_window_thread, App};
use crate::desk::Canvas;
use office_paint::{Bitmap, Color, Rect, Surface};
use office_paint::tiny_skia::Transform;
use office_pdf::{Area, Picture, Request, Studio, Turn};
use slint::{ComponentHandle, Image, Model, Rgba8Pixel, SharedPixelBuffer};

const BACK: Color = Color::rgb(0xe2, 0xe8, 0xf0);
const EDGE: Color = Color::rgb(0xcb, 0xd5, 0xe1);
const THUMB_WIDTH: f32 = 100.0;
const THUMB_HEIGHT: f32 = 108.0;
const THUMB_STEP: f32 = 150.0;
const THUMBS_KEPT: usize = 24;

fn thumb_request(page: usize, (width, height): (f32, f32), scale: f32) -> Request {
    let fit = (THUMB_WIDTH / width).min(THUMB_HEIGHT / height) * scale;
    let (width, height) = ((width * fit).round().max(1.0) as u32, (height * fit).round().max(1.0) as u32);
    Request { page, width, height, turn: Turn::None, area: Area { left: 0, top: 0, width, height } }
}

fn same_size(left: &Request, right: &Request) -> bool {
    (left.page, left.width, left.height, left.turn) == (right.page, right.width, right.height, right.turn)
}

fn part_of(rect: Rect, request: &Request) -> Rect {
    let (across, down) = (rect.width / request.width as f32, rect.height / request.height as f32);
    let area = request.area;
    Rect::new(rect.x + area.left as f32 * across, rect.y + area.top as f32 * down, area.width as f32 * across, area.height as f32 * down)
}

fn image_of(picture: &Picture) -> Image {
    let area = picture.request.area;
    Image::from_rgba8(SharedPixelBuffer::<Rgba8Pixel>::clone_from_slice(&picture.pixels, area.width, area.height))
}

impl Reader {
    fn paint(&self, canvas: Canvas) {
        let scale = canvas.scale;
        let mut surface = Surface::new(canvas.pixels, canvas.width, canvas.height, scale);
        surface.fill(Rect::new(0.0, 0.0, canvas.width as f32 / scale, canvas.height as f32 / scale), BACK);
        for spot in self.view.spots() {
            surface.fill(spot.rect, Color::WHITE);
            if let Some(picture) = self.pictures.get(&spot.page).filter(|picture| picture.request.turn == self.view.turn()) {
                let (request, area) = (&picture.request, picture.request.area);
                if same_size(request, &self.view.request(spot, scale)) {
                    let at = |start: f32, offset: u32| (start * scale).round() as i32 + offset as i32;
                    surface.copy(at(spot.rect.x, area.left), at(spot.rect.y, area.top), area.width, &picture.pixels);
                } else if let Some(bitmap) = Bitmap::from_premultiplied(area.width, area.height, picture.pixels.clone()) {
                    surface.image(&bitmap, part_of(spot.rect, request), Transform::identity(), 1.0);
                }
            }
            surface.frame(spot.rect, 1, EDGE);
        }
    }

    fn wanted_pages(&mut self, scale: f32) -> Vec<Request> {
        let spots = self.view.spots();
        self.pictures.retain(|page, _| spots.iter().any(|spot| spot.page == *page));
        let lacks = |spot: &&office_pdf::Spot| {
            let request = self.view.request(**spot, scale);
            !self.failed.contains(&spot.page) && !self.pictures.get(&spot.page).is_some_and(|had| same_size(&had.request, &request) && had.request.area.holds(&self.view.seen(**spot, scale)))
        };
        spots.iter().filter(lacks).map(|spot| self.view.request(*spot, scale)).collect()
    }

    fn wanted_thumbs(&self, (first, last): (usize, usize), scale: f32) -> Vec<Request> {
        let sizes = self.document.pages();
        (first..=last.min(sizes.len().saturating_sub(1))).filter(|page| !self.thumbed.contains(page) && !self.failed.contains(page)).map(|page| thumb_request(page, sizes[page], scale)).collect()
    }
}

impl App {
    pub(crate) fn paint_pages(&self) {
        let show = |picture| self.pages().set_picture(picture);
        self.paint_onto(self.reader.size.get(), show, |canvas| {
            self.with_reader(|reader| reader.paint(canvas));
        });
        self.want_pictures();
    }

    fn thumbs_seen(&self) -> (usize, usize) {
        let (top, height) = self.reader.seen.get();
        ((top / THUMB_STEP).max(0.0) as usize, ((top + height) / THUMB_STEP).max(0.0) as usize)
    }

    pub(super) fn want_pictures(&self) {
        let scale = self.home.window().scale_factor();
        let seen = self.thumbs_seen();
        let shown = self.pages().get_thumbs_shown();
        let started = self.with_reader(|reader| {
            let mut wanted = reader.wanted_pages(scale);
            if shown {
                wanted.extend(reader.wanted_thumbs(seen, scale));
            }
            if wanted.is_empty() && reader.studio.is_none() {
                return Ok(());
            }
            if reader.studio.is_none() {
                reader.studio = Some(self.open_studio(reader)?);
            }
            if let Some(studio) = &reader.studio {
                studio.want(wanted);
            }
            Ok::<_, std::io::Error>(())
        });
        if let Some(Err(error)) = started {
            eprintln!("pdf: {error}");
            self.fail("Không vẽ được các trang của tệp PDF này.");
        }
    }

    fn open_studio(&self, reader: &Reader) -> std::io::Result<Studio> {
        let round = reader.round;
        Studio::new(reader.document.file(), move |request, picture| on_window_thread(move |app| app.take_picture(round, request, picture)))
    }

    pub(super) fn take_picture(&self, round: u64, request: Request, picture: Option<Picture>) {
        let scale = self.home.window().scale_factor();
        let taken = self.with_reader(|reader| {
            if reader.round != round {
                return None;
            }
            let Some(picture) = picture else {
                reader.failed.insert(request.page);
                return Some((false, None));
            };
            let size = reader.document.pages().get(request.page).copied()?;
            let thumb = (request == thumb_request(request.page, size, scale)).then(|| image_of(&picture));
            if thumb.is_some() {
                reader.thumbed.insert(request.page);
            }
            let shown = reader.view.spots().into_iter().any(|spot| spot.page == request.page && same_size(&reader.view.request(spot, scale), &request));
            if shown {
                reader.pictures.insert(request.page, picture);
            }
            Some((shown, thumb))
        });
        match taken.flatten() {
            Some((false, None)) if self.with_reader(|reader| reader.failed.contains(&request.page)) == Some(true) => self.fail(&self.text.fill("Không vẽ được trang {0} của tệp PDF này.", &[&(request.page + 1).to_string()])),
            Some((shown, thumb)) => {
                if let Some(image) = thumb {
                    self.put_thumb(request.page, image);
                }
                if shown {
                    self.paint_soon();
                }
            }
            None => {}
        }
    }

    fn put_thumb(&self, page: usize, picture: Image) {
        let (first, last) = self.thumbs_seen();
        let far = |other: usize| other + THUMBS_KEPT < first || other > last + THUMBS_KEPT;
        let gone = self.with_reader(|reader| {
            let gone: Vec<usize> = reader.thumbed.iter().copied().filter(|other| far(*other)).collect();
            reader.thumbed.retain(|other| !far(*other));
            gone
        });
        let put = |page: usize, picture: Image| {
            if let Some(row) = self.reader.thumbs.row_data(page) {
                self.reader.thumbs.set_row_data(page, crate::PageThumb { picture, ..row });
            }
        };
        put(page, picture);
        gone.unwrap_or_default().into_iter().for_each(|page| put(page, Image::default()));
    }
}
