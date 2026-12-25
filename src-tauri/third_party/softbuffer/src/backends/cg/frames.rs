//! Frames drawn straight into memory shared with the window server.
use crate::SoftBufferError;
use objc2_core_foundation::{CFDictionary, CFNumber, CFRetained, CFString};
use objc2_core_graphics::CGColorSpace;
use objc2_io_surface::{
    kIOSurfaceBytesPerElement, kIOSurfaceBytesPerRow, kIOSurfaceColorSpace, kIOSurfaceHeight,
    kIOSurfacePixelFormat, kIOSurfaceWidth, IOSurfaceLockOptions, IOSurfacePurgeabilityState,
    IOSurfaceRef,
};

use std::mem::size_of;
use std::ptr;
use std::slice;

const PIXEL_BYTES: usize = size_of::<u32>();
const PIXEL_FORMAT: i64 = u32::from_be_bytes(*b"BGRA") as i64;
const NEW: u8 = 0;
const SAME: u8 = 1;
const SWAPPED: u8 = 2;

fn failed(what: &str) -> SoftBufferError {
    SoftBufferError::PlatformError(Some(what.to_owned()), None)
}

#[derive(Debug)]
struct Frame(CFRetained<IOSurfaceRef>);

// SAFETY: `IOSurface` is documented as thread safe, and the pixels are only reached through `Frames`.
unsafe impl Send for Frame {}

impl Frame {
    fn new(width: usize, height: usize, colors: &CGColorSpace) -> Result<Self, SoftBufferError> {
        // SAFETY: The keys are constants exported by the framework.
        let keys: [&CFString; 5] = unsafe {
            [kIOSurfaceWidth, kIOSurfaceHeight, kIOSurfaceBytesPerElement, kIOSurfaceBytesPerRow, kIOSurfacePixelFormat]
        };
        let values = [width as i64, height as i64, PIXEL_BYTES as i64, (width * PIXEL_BYTES) as i64, PIXEL_FORMAT].map(CFNumber::new_i64);
        let properties = CFDictionary::from_slices(&keys, &values.each_ref().map(|value| &**value));
        // SAFETY: Every value has the type its key asks for.
        let surface = unsafe { IOSurfaceRef::new(properties.as_opaque()) }.ok_or_else(|| failed("no shared memory for the window"))?;
        if let Some(profile) = colors.property_list() {
            // SAFETY: The colour space takes the property list of a `CGColorSpace`.
            unsafe { surface.set_value(kIOSurfaceColorSpace, &profile) };
        }
        Ok(Self(surface))
    }

    fn fits(&self, width: usize, height: usize) -> bool {
        self.0.width() == width && self.0.height() == height
    }

    fn packed(&self) -> bool {
        self.0.bytes_per_row() == self.0.width() * PIXEL_BYTES
    }

    fn lock(&self) {
        // SAFETY: The seed is optional.
        unsafe { self.0.lock(IOSurfaceLockOptions::empty(), ptr::null_mut()) };
    }

    fn unlock(&self) {
        // SAFETY: The seed is optional and the surface was locked with the same options.
        unsafe { self.0.unlock(IOSurfaceLockOptions::empty(), ptr::null_mut()) };
    }

    /// Lets the system take the memory back while nothing shows this frame.
    fn let_go(&self) {
        // SAFETY: The old state is optional.
        unsafe { self.0.set_purgeable(IOSurfacePurgeabilityState::PurgeableVolatile.0, ptr::null_mut()) };
    }

    /// Returns whether the pixels are still there.
    fn take_back(&self) -> bool {
        let mut before = IOSurfacePurgeabilityState::PurgeableEmpty.0;
        // SAFETY: `before` outlives the call.
        let status = unsafe { self.0.set_purgeable(IOSurfacePurgeabilityState::PurgeableNonVolatile.0, &mut before) };
        status == 0 && before != IOSurfacePurgeabilityState::PurgeableEmpty.0
    }

    fn words(&self) -> usize {
        self.0.bytes_per_row() / PIXEL_BYTES * self.0.height()
    }

    fn pixels(&self) -> &[u32] {
        // SAFETY: The surface is mapped for as long as it lives and holds this many pixels.
        unsafe { slice::from_raw_parts(self.0.base_address().cast().as_ptr(), self.words()) }
    }

    fn pixels_mut(&mut self) -> &mut [u32] {
        // SAFETY: As in `pixels`, and only the frame that is not on screen is written to.
        unsafe { slice::from_raw_parts_mut(self.0.base_address().cast().as_ptr(), self.words()) }
    }

    fn copy_rows(&mut self, from: &[u32]) {
        let (width, stride) = (self.0.width(), self.0.bytes_per_row() / PIXEL_BYTES);
        for (to, from) in self.pixels_mut().chunks_mut(stride).zip(from.chunks(width)) {
            to[..width].copy_from_slice(from);
        }
    }
}

#[derive(Debug, Default)]
pub(super) struct Frames {
    shown: Option<Frame>,
    next: Option<Frame>,
    unpacked: Vec<u32>,
    age: u8,
    drawing: bool,
}

impl Frames {
    /// Prepares the frame that is drawn next.
    pub(super) fn begin(&mut self, width: usize, height: usize, colors: &CGColorSpace) -> Result<(), SoftBufferError> {
        let kept = self.next.take().filter(|frame| frame.fits(width, height) && !frame.0.is_in_use());
        let intact = kept.as_ref().is_some_and(Frame::take_back);
        let frame = match kept {
            Some(frame) => frame,
            None => Frame::new(width, height, colors)?,
        };
        self.age = if frame.packed() {
            self.unpacked = Vec::new();
            if intact { SWAPPED } else { NEW }
        } else {
            self.reuse_unpacked(width * height)
        };
        frame.lock();
        self.drawing = true;
        self.next = Some(frame);
        Ok(())
    }

    fn reuse_unpacked(&mut self, length: usize) -> u8 {
        if self.unpacked.len() == length {
            return SAME;
        }
        self.unpacked = vec![0; length];
        NEW
    }

    pub(super) fn age(&self) -> u8 {
        self.age
    }

    pub(super) fn pixels(&self) -> &[u32] {
        match &self.next {
            Some(frame) if self.unpacked.is_empty() => frame.pixels(),
            _ => &self.unpacked,
        }
    }

    pub(super) fn pixels_mut(&mut self) -> &mut [u32] {
        match &mut self.next {
            Some(frame) if self.unpacked.is_empty() => frame.pixels_mut(),
            _ => &mut self.unpacked,
        }
    }

    /// Ends the drawing. Nothing changes on screen until `show`.
    pub(super) fn end(&mut self) {
        if let Some(frame) = self.next.as_ref().filter(|_| std::mem::take(&mut self.drawing)) {
            frame.unlock();
        }
    }

    /// Hands the finished frame to `present` and keeps the one it replaces for the next drawing.
    pub(super) fn show(&mut self, present: impl FnOnce(&IOSurfaceRef)) {
        let Some(mut frame) = self.next.take() else { return };
        if !self.unpacked.is_empty() {
            frame.copy_rows(&self.unpacked);
        }
        frame.unlock();
        self.drawing = false;
        present(&frame.0);
        self.next = self.shown.replace(frame);
        if let Some(frame) = &self.next {
            frame.let_go();
        }
    }
}
