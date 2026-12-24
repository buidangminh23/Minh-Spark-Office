use objc2::runtime::{AnyObject, ClassBuilder, Sel};
use objc2::rc::Retained;
use objc2::{class, msg_send, sel, ClassType};
use office_home::remote;
use std::path::PathBuf;

const HANDLER_CLASS: &std::ffi::CStr = c"OfficeHomeDocuments";
const CORE_SUITE: u32 = u32::from_be_bytes(*b"aevt");
const OPEN_DOCUMENTS: u32 = u32::from_be_bytes(*b"odoc");
const DIRECT_OBJECT: u32 = u32::from_be_bytes(*b"----");

#[link(name = "AppKit", kind = "framework")]
extern "C" {
    static NSApplicationWillFinishLaunchingNotification: *const AnyObject;
}

unsafe fn text(object: &AnyObject) -> Option<String> {
    let bytes: *const std::ffi::c_char = unsafe { msg_send![object, UTF8String] };
    (!bytes.is_null()).then(|| unsafe { std::ffi::CStr::from_ptr(bytes) }.to_string_lossy().into_owned())
}

unsafe fn document(list: &AnyObject, index: isize) -> Option<PathBuf> {
    unsafe {
        let item: Option<Retained<AnyObject>> = msg_send![list, descriptorAtIndex: index];
        let url: Option<Retained<AnyObject>> = msg_send![&*item?, fileURLValue];
        let path: Option<Retained<AnyObject>> = msg_send![&*url?, path];
        text(&*path?).map(PathBuf::from)
    }
}

extern "C-unwind" fn open_documents(_: &AnyObject, _: Sel, event: *mut AnyObject, _: *mut AnyObject) {
    let Some(event) = (unsafe { event.as_ref() }) else {
        return;
    };
    let list: Option<Retained<AnyObject>> = unsafe { msg_send![event, paramDescriptorForKeyword: DIRECT_OBJECT] };
    let Some(list) = list else {
        return;
    };
    let count: isize = unsafe { msg_send![&*list, numberOfItems] };
    let paths: Vec<PathBuf> = (1..=count).filter_map(|index| unsafe { document(&list, index) }).collect();
    if !paths.is_empty() {
        remote::open_paths(paths);
    }
}

extern "C-unwind" fn application_starts(handler: &AnyObject, _: Sel, _: *mut AnyObject) {
    unsafe {
        let manager: Retained<AnyObject> = msg_send![class!(NSAppleEventManager), sharedAppleEventManager];
        let _: () = msg_send![&*manager,
            setEventHandler: handler,
            andSelector: sel!(openDocuments:withReply:),
            forEventClass: CORE_SUITE,
            andEventID: OPEN_DOCUMENTS
        ];
    }
}

pub fn receive_documents() {
    let Some(mut builder) = ClassBuilder::new(HANDLER_CLASS, objc2::runtime::NSObject::class()) else {
        return;
    };
    unsafe {
        builder.add_method(sel!(openDocuments:withReply:), open_documents as extern "C-unwind" fn(_, _, _, _));
        builder.add_method(sel!(applicationStarts:), application_starts as extern "C-unwind" fn(_, _, _));
        let handler: Retained<AnyObject> = msg_send![builder.register(), new];
        let center: Retained<AnyObject> = msg_send![class!(NSNotificationCenter), defaultCenter];
        let _: () = msg_send![&*center,
            addObserver: &*handler,
            selector: sel!(applicationStarts:),
            name: NSApplicationWillFinishLaunchingNotification,
            object: std::ptr::null::<AnyObject>()
        ];
        std::mem::forget(handler);
    }
}
