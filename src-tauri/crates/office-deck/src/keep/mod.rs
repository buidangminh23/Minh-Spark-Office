mod charts;
mod compare;
mod copy;
mod edit;
mod merge;
mod outline;

use crate::error::DeckError;
use crate::js::Object;
use crate::package::Package;
use crate::read;
use merge::Merge;

pub fn write(presentation: &Object, title: &str, original: &[u8]) -> Result<Option<Vec<u8>>, DeckError> {
    let base = Package::open(original)?;
    let (before, _) = read::presentation(&base, title)?;
    if !compare::same_frame(&before, presentation) {
        return Ok(None);
    }
    let merge = Merge::new(base, &before, presentation)?;
    if merge.is_untouched() && compare::same_order(&before, presentation) {
        let changed = merge.comments_only()?;
        return changed.map_or_else(|| Ok(original.to_vec()), |package| package.save()).map(Some);
    }
    merge.package(title)?.save().map(Some)
}
