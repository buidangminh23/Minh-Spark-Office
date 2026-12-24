use super::handover;
use serde::{Deserialize, Serialize};
use std::fs::OpenOptions;
use std::io::{BufRead, BufReader, Error, ErrorKind, Read, Result, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

const INSTANCE_FILE: &str = "instance.json";
const LOCK_FILE: &str = "instance.lock";
const CONNECT_LIMIT: Duration = Duration::from_millis(500);
const SOCKET_LIMIT: Duration = Duration::from_secs(2);
const RETRY: Duration = Duration::from_millis(250);
const RETRY_LIMIT: Duration = Duration::from_secs(40);
const MAX_MESSAGE_BYTES: u64 = 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Message {
    pub cwd: PathBuf,
    pub args: Vec<String>,
}

impl Message {
    pub fn from_environment() -> Self {
        Self {
            cwd: std::env::current_dir().unwrap_or_default(),
            args: std::env::args_os().map(|argument| argument.to_string_lossy().into_owned()).collect(),
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Envelope {
    token: String,
    message: Message,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Reply {
    Accepted,
    Busy,
}

#[derive(Serialize, Deserialize)]
struct Address {
    port: u16,
    token: String,
    process: u32,
}

type Handler = Box<dyn Fn(Message) -> Reply + Send>;

#[derive(Clone)]
pub struct Entry {
    file: PathBuf,
    token: String,
    address: Vec<u8>,
}

impl Entry {
    pub fn publish(&self) -> Result<()> {
        write_private(&self.file, &self.address)
    }

    pub fn take_back(&self) {
        if let Err(error) = self.publish() {
            eprintln!("instance: {}", error.kind());
        }
    }
}

pub struct Server {
    entry: Entry,
    handler: Arc<Mutex<Option<Handler>>>,
}

pub enum Claim {
    Primary(Server),
    Forwarded,
}

fn same_token(left: &str, right: &str) -> bool {
    left.len() == right.len() && left.bytes().zip(right.bytes()).fold(0, |difference, (a, b)| difference | (a ^ b)) == 0
}

fn read_address(file: &Path) -> Option<Address> {
    serde_json::from_slice(&std::fs::read(file).ok()?).ok()
}

fn write_private(file: &Path, bytes: &[u8]) -> Result<()> {
    let staged = file.with_extension("new");
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(&staged)?.write_all(bytes)?;
    std::fs::rename(&staged, file)
}

fn answer(mut stream: TcpStream, token: &str, handler: &Mutex<Option<Handler>>) -> Result<()> {
    stream.set_read_timeout(Some(SOCKET_LIMIT))?;
    stream.set_write_timeout(Some(SOCKET_LIMIT))?;
    let mut line = Vec::new();
    BufReader::new((&stream).take(MAX_MESSAGE_BYTES)).read_until(b'\n', &mut line)?;
    let envelope: Envelope = serde_json::from_slice(&line)?;
    if !same_token(&envelope.token, token) {
        return Err(ErrorKind::PermissionDenied.into());
    }
    let reply = handler.lock().unwrap_or_else(PoisonError::into_inner).as_ref().map_or(Reply::Busy, |handler| handler(envelope.message));
    stream.write_all(&serde_json::to_vec(&reply)?)
}

impl Server {
    fn register(folder: &Path) -> Result<Self> {
        let server = Self::listen(folder)?;
        server.entry.publish()?;
        Ok(server)
    }

    pub fn listen(folder: &Path) -> Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let token = uuid::Uuid::new_v4().to_string();
        let address = Address { port: listener.local_addr()?.port(), token: token.clone(), process: std::process::id() };
        let entry = Entry { file: folder.join(INSTANCE_FILE), token: token.clone(), address: serde_json::to_vec(&address)? };
        let server = Self { entry, handler: Arc::default() };
        let handler = Arc::clone(&server.handler);
        std::thread::Builder::new().name("office-instance".to_owned()).spawn(move || {
            for stream in listener.incoming() {
                match stream {
                    Ok(stream) => {
                        if let Err(error) = answer(stream, &token, &handler) {
                            eprintln!("instance: {}", error.kind());
                        }
                    }
                    Err(_) => std::thread::sleep(RETRY),
                }
            }
        })?;
        Ok(server)
    }

    pub fn entry(&self) -> Entry {
        self.entry.clone()
    }

    pub fn on_message(&self, handler: impl Fn(Message) -> Reply + Send + 'static) {
        *self.handler.lock().unwrap_or_else(PoisonError::into_inner) = Some(Box::new(handler));
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        if read_address(&self.entry.file).is_some_and(|address| address.token == self.entry.token) {
            let _ = std::fs::remove_file(&self.entry.file);
        }
    }
}

fn connect(address: &Address) -> Option<TcpStream> {
    TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, address.port)), CONNECT_LIMIT).ok()
}

fn send(mut stream: TcpStream, address: &Address, message: &Message) -> Result<Reply> {
    stream.set_read_timeout(Some(SOCKET_LIMIT))?;
    stream.set_write_timeout(Some(SOCKET_LIMIT))?;
    handover::allow_foreground(address.process);
    let mut line = serde_json::to_vec(&Envelope { token: address.token.clone(), message: message.clone() })?;
    line.push(b'\n');
    stream.write_all(&line)?;
    let mut reply = Vec::new();
    stream.take(MAX_MESSAGE_BYTES).read_to_end(&mut reply)?;
    Ok(serde_json::from_slice(&reply)?)
}

pub fn forward(folder: &Path, paths: Vec<PathBuf>) {
    if paths.is_empty() {
        return;
    }
    let program = std::iter::once(String::new());
    let message = Message { cwd: folder.to_owned(), args: program.chain(paths.into_iter().map(|path| path.to_string_lossy().into_owned())).collect() };
    let running = read_address(&folder.join(INSTANCE_FILE)).and_then(|address| Some((connect(&address)?, address)));
    let reply = running.ok_or(ErrorKind::NotConnected.into()).and_then(|(stream, address)| send(stream, &address, &message));
    if !matches!(reply, Ok(Reply::Accepted)) {
        eprintln!("instance: files could not be passed on");
    }
}

pub fn claim(folder: &Path, message: Message) -> Result<Claim> {
    let started = Instant::now();
    let lock = OpenOptions::new().create(true).truncate(false).write(true).open(folder.join(LOCK_FILE))?;
    while started.elapsed() < RETRY_LIMIT {
        lock.lock()?;
        let running = read_address(&folder.join(INSTANCE_FILE)).and_then(|address| Some((connect(&address)?, address)));
        let reply = running.map(|(stream, address)| send(stream, &address, &message));
        let claim = match reply {
            Some(Ok(Reply::Accepted)) => Some(Claim::Forwarded),
            Some(Ok(Reply::Busy)) => None,
            Some(Err(error)) if error.kind() == ErrorKind::TimedOut || error.kind() == ErrorKind::WouldBlock => None,
            Some(Err(_)) | None => Some(Claim::Primary(Server::register(folder)?)),
        };
        lock.unlock()?;
        if let Some(claim) = claim {
            return Ok(claim);
        }
        std::thread::sleep(RETRY);
    }
    Err(Error::new(ErrorKind::TimedOut, "the running window does not answer"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(argument: &str) -> Message {
        Message { cwd: PathBuf::from("/"), args: vec![argument.to_owned()] }
    }

    #[test]
    fn a_second_start_reaches_the_first_window() {
        let folder = tempfile::tempdir().unwrap();
        let Claim::Primary(server) = claim(folder.path(), message("a")).unwrap() else { panic!("first start") };
        let (received, messages) = std::sync::mpsc::channel();
        let busy_once = std::sync::atomic::AtomicBool::new(true);
        server.on_message(move |message| {
            if busy_once.swap(false, std::sync::atomic::Ordering::SeqCst) {
                return Reply::Busy;
            }
            received.send(message).unwrap();
            Reply::Accepted
        });
        assert!(matches!(claim(folder.path(), message("b")).unwrap(), Claim::Forwarded));
        assert_eq!(messages.recv().unwrap(), message("b"));
    }

    #[test]
    fn a_leftover_file_does_not_block_a_start() {
        let folder = tempfile::tempdir().unwrap();
        let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port();
        let address = Address { port, token: "t".into(), process: 1 };
        std::fs::write(folder.path().join(INSTANCE_FILE), serde_json::to_vec(&address).unwrap()).unwrap();
        assert!(matches!(claim(folder.path(), message("a")).unwrap(), Claim::Primary(_)));
    }

    #[test]
    fn a_successor_is_reachable_only_after_it_is_ready() {
        let folder = tempfile::tempdir().unwrap();
        let _old = Server::register(folder.path()).unwrap();
        let before = std::fs::read(folder.path().join(INSTANCE_FILE)).unwrap();
        let next = Server::listen(folder.path()).unwrap();
        assert_eq!(std::fs::read(folder.path().join(INSTANCE_FILE)).unwrap(), before);
        next.entry().publish().unwrap();
        let (received, messages) = std::sync::mpsc::channel();
        next.on_message(move |message| {
            received.send(message).unwrap();
            Reply::Accepted
        });
        forward(folder.path(), vec![PathBuf::from("/tệp.docx")]);
        assert_eq!(messages.recv().unwrap().args, ["", "/tệp.docx"]);
    }

    #[test]
    fn a_wrong_token_is_refused_and_a_replaced_server_keeps_the_new_file() {
        let folder = tempfile::tempdir().unwrap();
        let old = Server::register(folder.path()).unwrap();
        let mut address = read_address(&folder.path().join(INSTANCE_FILE)).unwrap();
        address.token = "x".repeat(address.token.len());
        old.on_message(|_| Reply::Accepted);
        assert!(send(connect(&address).unwrap(), &address, &message("a")).is_err());
        let _new = Server::register(folder.path()).unwrap();
        drop(old);
        assert!(folder.path().join(INSTANCE_FILE).exists());
    }
}
