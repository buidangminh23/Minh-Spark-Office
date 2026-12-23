use crate::error::{CoreError, Result};
use serde_json::Value;
use std::time::Duration;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(120);
const IDLE_TIMEOUT: Duration = Duration::from_secs(30);

#[allow(deprecated)]
pub(crate) fn install_tls() {
    let _ = rustls::crypto::ring::default_provider().install_default();
}

pub(crate) fn client() -> Result<reqwest::Client> {
    install_tls();
    reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .pool_idle_timeout(IDLE_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| CoreError::new("internal", "HTTP client"))
}

pub(crate) fn block_on<T>(work: impl std::future::Future<Output = Result<T>>) -> Result<T> {
    tokio::runtime::Builder::new_current_thread().enable_all().build()?.block_on(work)
}

fn network_error(error: &reqwest::Error) -> CoreError {
    let code = if error.is_timeout() { "deadline-exceeded" } else { "unavailable" };
    CoreError::new(code, "network")
}

fn status_code(status: u16) -> &'static str {
    match status {
        400 => "invalid-argument",
        401 => "unauthenticated",
        403 => "permission-denied",
        404 => "not-found",
        409 => "aborted",
        429 => "resource-exhausted",
        500 => "internal",
        _ => "unavailable",
    }
}

fn service_error(status: u16, body: &Value) -> CoreError {
    let body = body.get(0).unwrap_or(body);
    let error = body.get("error");
    let named = error.and_then(|error| error.get("status")).and_then(Value::as_str);
    let code = named.map_or_else(|| status_code(status).to_owned(), |name| name.to_ascii_lowercase().replace('_', "-"));
    let reason = error.and_then(|error| error.get("message")).and_then(Value::as_str).unwrap_or_default();
    let reason: String = reason.chars().take_while(|letter| letter.is_ascii_uppercase() || *letter == '_').collect();
    CoreError::new(&code, reason)
}

pub(crate) async fn send(request: reqwest::RequestBuilder) -> Result<Value> {
    let response = request.send().await.map_err(|error| network_error(&error))?;
    let status = response.status().as_u16();
    let body = response.bytes().await.map_err(|error| network_error(&error))?;
    if !(200..300).contains(&status) {
        return Err(service_error(status, &serde_json::from_slice(&body).unwrap_or(Value::Null)));
    }
    serde_json::from_slice(&body).map_err(|_| CoreError::new("unavailable", "response is not JSON"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn service_errors_keep_the_code_and_drop_free_text() {
        let denied = json!([{ "error": { "status": "PERMISSION_DENIED", "message": "Missing rights for user a@b.c" } }]);
        assert_eq!(service_error(403, &denied).to_string(), "permission-denied: M");
        let expired = json!({ "error": { "status": "INVALID_ARGUMENT", "message": "TOKEN_EXPIRED" } });
        assert_eq!(service_error(400, &expired).to_string(), "invalid-argument: TOKEN_EXPIRED");
        assert_eq!(service_error(429, &Value::Null).code(), "resource-exhausted");
    }
}
