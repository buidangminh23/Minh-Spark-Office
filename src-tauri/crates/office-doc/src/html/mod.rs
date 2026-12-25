mod attributes;
#[cfg(test)]
mod file_tests;
mod parse;
mod read;
mod rules;
mod schema;
mod style;
#[cfg(test)]
mod tests;
mod words;
mod write;

pub(crate) use parse::document_of;
pub(crate) use read::read;
pub(crate) use write::{escaped, write, write_inline};
