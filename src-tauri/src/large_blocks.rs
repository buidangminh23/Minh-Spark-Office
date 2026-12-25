use std::alloc::{GlobalAlloc, Layout, System};
use std::ptr::null_mut;

const LARGE: usize = 1024 * 1024;
const PAGE: usize = 16 * 1024;

pub struct LargeBlocks;

fn is_large(layout: &Layout) -> bool {
    layout.size() >= LARGE && layout.align() <= PAGE
}

unsafe fn map(size: usize) -> *mut u8 {
    let start = unsafe { libc::mmap(null_mut(), size, libc::PROT_READ | libc::PROT_WRITE, libc::MAP_PRIVATE | libc::MAP_ANON, -1, 0) };
    if start == libc::MAP_FAILED {
        null_mut()
    } else {
        start.cast()
    }
}

unsafe impl GlobalAlloc for LargeBlocks {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        unsafe { if is_large(&layout) { map(layout.size()) } else { System.alloc(layout) } }
    }

    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        unsafe { if is_large(&layout) { map(layout.size()) } else { System.alloc_zeroed(layout) } }
    }

    unsafe fn dealloc(&self, block: *mut u8, layout: Layout) {
        if is_large(&layout) {
            unsafe { libc::munmap(block.cast(), layout.size()) };
        } else {
            unsafe { System.dealloc(block, layout) }
        }
    }

    unsafe fn realloc(&self, block: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        let wanted = unsafe { Layout::from_size_align_unchecked(size, layout.align()) };
        if !is_large(&layout) && !is_large(&wanted) {
            return unsafe { System.realloc(block, layout, size) };
        }
        let moved = unsafe { self.alloc(wanted) };
        if !moved.is_null() {
            unsafe {
                moved.copy_from_nonoverlapping(block, layout.size().min(size));
                self.dealloc(block, layout);
            }
        }
        moved
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_block_keeps_its_bytes_across_the_limit() {
        let mut bytes: Vec<u8> = (0..LARGE - 1).map(|index| index as u8).collect();
        bytes.shrink_to_fit();
        let kept = bytes.clone();
        bytes.reserve_exact(3 * LARGE);
        assert_eq!(bytes, kept);
        bytes.truncate(100);
        bytes.shrink_to_fit();
        assert_eq!(bytes, kept[..100]);
    }

    #[test]
    fn a_large_block_starts_empty() {
        for _ in 0..4 {
            let mut bytes = vec![0_u8; 2 * LARGE + 5];
            assert!(bytes.iter().all(|byte| *byte == 0));
            bytes.fill(7);
        }
    }
}
