use crate::PdfError;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PageRange {
    pub label: String,
    pub pages: Vec<usize>,
}

fn bounds(part: &str) -> Option<(usize, usize)> {
    match part.split_once(['-', '–', '—']) {
        Some((start, end)) => Some((start.trim().parse().ok()?, end.trim().parse().ok()?)),
        None => part.parse().ok().map(|page| (page, page)),
    }
}

pub fn page_ranges(input: &str, pages: usize) -> Result<Vec<PageRange>, PdfError> {
    let parts: Vec<&str> = input.split([',', ';']).map(str::trim).filter(|part| !part.is_empty()).collect();
    if parts.is_empty() {
        return Err(PdfError::NoRange);
    }
    let range = |part: &str| {
        let (start, end) = bounds(part).filter(|(start, end)| *start >= 1 && end >= start && *end <= pages).ok_or_else(|| PdfError::BadRange { text: part.to_owned(), pages })?;
        let label = if start == end { start.to_string() } else { format!("{start}-{end}") };
        Ok(PageRange { label, pages: (start - 1..end).collect() })
    };
    parts.into_iter().map(range).collect()
}

pub fn unique_pages(ranges: &[PageRange]) -> Vec<usize> {
    let mut pages: Vec<usize> = ranges.iter().flat_map(|range| range.pages.iter().copied()).collect();
    pages.sort_unstable();
    pages.dedup();
    pages
}
