use std::error::Error;

fn main() -> Result<(), Box<dyn Error>> {
    let mut paths = std::env::args().skip(1);
    let (source, target) = (paths.next().ok_or("pass an .xlsx file")?, paths.next().ok_or("pass where to write the content")?);
    let name = std::path::Path::new(&source).file_name().ok_or("the file has no name")?.to_string_lossy().into_owned();
    std::fs::write(target, office_excel::read(&std::fs::read(&source)?, &name)?)?;
    Ok(())
}
