use crate::error::{CoreError, Result};
use crate::firestore::Cloud;
use crate::lock;
use crate::remote::Change;
use crate::store::RemoteFile;
use crate::wire::rpc::{ChangeType, CollectionSelector, Document, ListenRequest, ListenResponse, QueryTarget, ResponseType, StructuredQuery, Target, TargetChange};
use futures_util::{stream, StreamExt};
use std::time::{Duration, Instant};
use tonic::codegen::http::uri::PathAndQuery;
use tonic::transport::{Channel, ClientTlsConfig, Endpoint};
use tonic::{Code, Request, Status};

const TARGET_ID: i32 = 1;
const PATH: &str = "/google.firestore.v1.Firestore/Listen";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const KEEP_ALIVE: Duration = Duration::from_secs(30);
const TOKEN_SAVE_INTERVAL: Duration = Duration::from_secs(5 * 60);

fn status_error(status: &Status) -> CoreError {
    code_error(status.code())
}

fn code_error(code: Code) -> CoreError {
    let code = match code {
        Code::PermissionDenied => "permission-denied",
        Code::Unauthenticated => "unauthenticated",
        Code::ResourceExhausted => "resource-exhausted",
        Code::InvalidArgument => "invalid-argument",
        Code::DeadlineExceeded => "deadline-exceeded",
        Code::Aborted => "aborted",
        Code::Internal => "internal",
        _ => "unavailable",
    };
    CoreError::new(code, "listen")
}

fn remote_file(document: &Document) -> Option<RemoteFile> {
    let name = document.fields.get("meta").and_then(|meta| meta.get("name")).and_then(|name| name.text());
    Some(RemoteFile {
        id: document.name.rsplit('/').next()?.to_owned(),
        revision: document.fields.get("revision")?.text()?.to_owned(),
        name: name.map(str::to_owned),
        changed: document.update_time.as_ref().map_or(0, |time| time.micros()),
    })
}

struct Session<'a> {
    cloud: &'a Cloud,
    on_change: &'a dyn Fn(Change) -> Result<()>,
    token_key: String,
    waiting: Vec<RemoteFile>,
    current: bool,
    saved: Option<Instant>,
}

impl Session<'_> {
    fn save_token(&mut self, token: &[u8]) -> Result<()> {
        lock(&self.cloud.store).set_setting(&self.token_key, Some(token))?;
        self.saved = Some(Instant::now());
        Ok(())
    }

    fn start_over(&mut self) -> Result<()> {
        self.waiting.clear();
        self.current = false;
        lock(&self.cloud.store).set_setting(&self.token_key, None)?;
        (self.on_change)(Change::Reset)
    }

    fn settle(&mut self, change: &TargetChange) -> Result<()> {
        let changed = !self.waiting.is_empty();
        if changed {
            (self.on_change)(Change::Files(std::mem::take(&mut self.waiting)))?;
        }
        let became_current = change.change() == ChangeType::Current && !self.current;
        if became_current {
            self.current = true;
            (self.on_change)(Change::Current)?;
        }
        let due = changed || became_current || self.saved.is_none_or(|saved| saved.elapsed() >= TOKEN_SAVE_INTERVAL);
        if self.current && due && !change.resume_token.is_empty() {
            self.save_token(&change.resume_token)?;
        }
        Ok(())
    }

    fn target_change(&mut self, change: &TargetChange) -> Result<()> {
        match change.change() {
            ChangeType::Remove => {
                self.start_over()?;
                Err(change.cause.as_ref().map_or_else(|| code_error(Code::Unavailable), |cause| code_error(Code::from(cause.code))))
            }
            ChangeType::Reset => self.start_over(),
            ChangeType::Current => self.settle(change),
            ChangeType::NoChange if change.read_time.is_some() => self.settle(change),
            ChangeType::NoChange | ChangeType::Add => Ok(()),
        }
    }

    fn receive(&mut self, response: ListenResponse) -> Result<()> {
        match response.response {
            Some(ResponseType::DocumentChange(change)) => {
                self.waiting.extend(change.document.as_ref().and_then(remote_file));
                Ok(())
            }
            Some(ResponseType::TargetChange(change)) => self.target_change(&change),
            Some(ResponseType::Filter(filter)) => {
                if !self.waiting.is_empty() {
                    (self.on_change)(Change::Files(std::mem::take(&mut self.waiting)))?;
                }
                let scope = crate::Scope::Account(self.cloud.uid.clone());
                let known = lock(&self.cloud.store).remote_files(&scope)?.len();
                if known == filter.count as usize {
                    return Ok(());
                }
                self.start_over()?;
                Err(CoreError::new("aborted", "listen filter"))
            }
            None => Ok(()),
        }
    }
}

async fn connect(address: &str) -> Result<Channel> {
    crate::http::install_tls();
    let failed = |_| CoreError::new("unavailable", "listen connection");
    let endpoint = Endpoint::from_shared(address.to_owned()).map_err(failed)?.connect_timeout(CONNECT_TIMEOUT).http2_keep_alive_interval(KEEP_ALIVE).keep_alive_while_idle(true);
    let endpoint = if address.starts_with("https:") { endpoint.tls_config(ClientTlsConfig::new().with_webpki_roots()).map_err(failed)? } else { endpoint };
    endpoint.connect().await.map_err(failed)
}

fn first_request(cloud: &Cloud, resume_token: Vec<u8>) -> ListenRequest {
    let query = StructuredQuery { from: vec![CollectionSelector { collection_id: "files".to_owned() }] };
    ListenRequest {
        database: cloud.database(),
        add_target: Some(Target { query: Some(QueryTarget { parent: cloud.owner(), structured_query: Some(query) }), resume_token, target_id: TARGET_ID }),
    }
}

pub(crate) async fn listen(cloud: &Cloud, on_change: &dyn Fn(Change) -> Result<()>) -> Result<()> {
    let id_token = cloud.auth.id_token(&cloud.http, &cloud.uid).await?;
    let token_key = format!("listen:{}", cloud.uid);
    let resume_token = lock(&cloud.store).setting(&token_key)?.unwrap_or_default();
    let mut session = Session { cloud, on_change, token_key, waiting: Vec::new(), current: false, saved: None };
    if resume_token.is_empty() {
        session.start_over()?;
    }
    let invalid = |_| CoreError::new("internal", "listen header");
    let mut request = Request::new(stream::once(std::future::ready(first_request(cloud, resume_token))).chain(stream::pending()));
    request.metadata_mut().insert("authorization", format!("Bearer {id_token}").parse().map_err(invalid)?);
    request.metadata_mut().insert("google-cloud-resource-prefix", cloud.database().parse().map_err(invalid)?);
    let mut client = tonic::client::Grpc::new(connect(&cloud.config.endpoints.firestore).await?);
    client.ready().await.map_err(|_| CoreError::new("unavailable", "listen connection"))?;
    let codec = tonic_prost::ProstCodec::<ListenRequest, ListenResponse>::default();
    let opened = client.streaming(request, PathAndQuery::from_static(PATH), codec).await;
    let mut responses = opened.map_err(|status| rejected(cloud, &status))?.into_inner();
    while let Some(response) = responses.message().await.map_err(|status| rejected(cloud, &status))? {
        session.receive(response)?;
    }
    Err(CoreError::new("unavailable", "listen closed"))
}

fn rejected(cloud: &Cloud, status: &Status) -> CoreError {
    if status.code() == Code::Unauthenticated {
        cloud.auth.distrust_id_token();
    }
    status_error(status)
}
