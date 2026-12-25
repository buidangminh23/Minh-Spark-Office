use super::{Done, Job, Outcome};
use crate::PrintError;
use objc2::encode::{Encode, Encoding};
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool, NSObject};
use objc2::{class, define_class, msg_send, sel, AnyThread};
use std::cell::RefCell;
use std::ffi::{c_void, CString};

const LANDSCAPE: isize = 1;
const SCALE_DOWN_TO_FIT: isize = 2;

#[repr(C)]
#[derive(Clone, Copy)]
struct PageArea {
    corner: [f64; 2],
    size: [f64; 2],
}

unsafe impl Encode for PageArea {
    const ENCODING: Encoding = Encoding::Struct("CGRect", &[Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]), Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING])]);
}

#[link(name = "PDFKit", kind = "framework")]
extern "C" {}

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "OfficePrintListener"]
    struct Listener;

    impl Listener {
        #[unsafe(method(printOperationDidRun:success:contextInfo:))]
        fn did_run(&self, _operation: *mut AnyObject, success: Bool, context: *mut c_void) {
            if context.is_null() {
                return;
            }
            let done = unsafe { Box::from_raw(context.cast::<Done>()) };
            done(Ok(if success.as_bool() { Outcome::Sent } else { Outcome::Cancelled }));
        }
    }
);

thread_local! {
    static LISTENER: RefCell<Option<Retained<Listener>>> = const { RefCell::new(None) };
}

fn listener() -> *mut AnyObject {
    LISTENER.with_borrow_mut(|slot| {
        let listener = slot.get_or_insert_with(|| unsafe { msg_send![Listener::alloc(), init] });
        Retained::as_ptr(listener).cast::<AnyObject>().cast_mut()
    })
}

pub fn print(job: Job, done: Done) {
    match unsafe { operation(&job) } {
        Ok(operation) => {
            let window: *mut AnyObject = unsafe { msg_send![job.window as *mut AnyObject, window] };
            let context = Box::into_raw(Box::new(done)).cast::<c_void>();
            let _: () = unsafe {
                msg_send![&*operation, runOperationModalForWindow: window, delegate: listener(), didRunSelector: sel!(printOperationDidRun:success:contextInfo:), contextInfo: context]
            };
        }
        Err(error) => done(Err(error)),
    }
}

unsafe fn operation(job: &Job) -> Result<Retained<AnyObject>, PrintError> {
    let failed = |what: &str| PrintError::Failed(what.to_owned());
    if job.window == 0 {
        return Err(failed("no window to print from"));
    }
    let data: Option<Retained<AnyObject>> = msg_send![class!(NSData), dataWithBytes: job.file.as_ptr().cast::<c_void>(), length: job.file.len()];
    let data = data.ok_or_else(|| failed("no memory for the file"))?;
    let document: Option<Retained<AnyObject>> = msg_send![msg_send![class!(PDFDocument), alloc], initWithData: &*data];
    let document = document.ok_or_else(|| failed("the file cannot be read"))?;
    let shared: Retained<AnyObject> = msg_send![class!(NSPrintInfo), sharedPrintInfo];
    let info: Retained<AnyObject> = msg_send![&*shared, copy];
    let page: Option<Retained<AnyObject>> = msg_send![&*document, pageAtIndex: 0usize];
    if let Some(page) = page {
        let area: PageArea = msg_send![&*page, boundsForBox: 0isize];
        if area.size[0] > area.size[1] {
            let _: () = msg_send![&*info, setOrientation: LANDSCAPE];
        }
    }
    let operation: Option<Retained<AnyObject>> = msg_send![&*document, printOperationForPrintInfo: &*info, scalingMode: SCALE_DOWN_TO_FIT, autoRotate: Bool::YES];
    let operation = operation.ok_or_else(|| failed("the print job cannot be prepared"))?;
    if let Ok(title) = CString::new(job.title.replace('\0', "")) {
        let title: Option<Retained<AnyObject>> = msg_send![class!(NSString), stringWithUTF8String: title.as_ptr()];
        let _: () = msg_send![&*operation, setJobTitle: title.as_deref()];
    }
    Ok(operation)
}
