use office_core::{Core, CoreConfig, CoreEvent, Endpoints, FileMeta, FirebaseConfig, Result, Scope, SignInEvent};
use serde_json::{json, Value};
use std::io::{BufRead, Write};

fn say(value: &Value) {
    let mut output = std::io::stdout().lock();
    let _ = writeln!(output, "{value}");
    let _ = output.flush();
}

fn json_or_null(bytes: Option<Vec<u8>>) -> Value {
    bytes.and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or(Value::Null)
}

fn run(core: &Core, request: &Value) -> Result<Value> {
    let scope: Scope = core.active_scope();
    let text = |key: &str| request[key].as_str().unwrap_or_default();
    let bytes = |key: &str| request.get(key).filter(|value| !value.is_null()).map(|value| value.to_string().into_bytes());
    match text("call") {
        "signIn" => core.begin_sign_in().map(|sign_in| json!(sign_in)),
        "session" => Ok(json!(core.session())),
        "webSession" => Ok(json!(core.web_session()?.map(|session| json!({ "refreshToken": session.refresh_token, "expiresAt": session.expires_at })))),
        "adopt" => core.adopt_session(text("refreshToken")).map(|session| json!(session)),
        "signOut" => core.sign_out().map(|()| Value::Null),
        "start" => core.start_engine().map(|()| Value::Null),
        "stop" => Ok(json!(core.stop_engine())),
        "syncNow" => {
            core.sync_now();
            Ok(Value::Null)
        }
        "status" => Ok(json!(core.sync_status())),
        "hold" => {
            core.set_active_file(request["id"].as_str());
            Ok(Value::Null)
        }
        "list" => core.list_files(&scope).map(|files| json!(files)),
        "load" => core.load_content(&scope, text("id")).map(json_or_null),
        "versions" => core.list_versions(&scope, text("id")).map(|list| json_or_null(Some(list))),
        "save" => {
            let meta: FileMeta = serde_json::from_value(request["meta"].clone()).map_err(|_| office_core::CoreError::new("driver", "meta"))?;
            core.save_file(&scope, meta, bytes("content").as_deref()).map(|()| Value::Null)
        }
        "saveVersion" => core.save_version(&scope, text("id"), &bytes("content").unwrap_or_default(), Some("v")).map(|version| json!(version)),
        "remove" => core.remove_file(&scope, text("id")).map(|()| Value::Null),
        _ => Err(office_core::CoreError::new("driver", "unknown call")),
    }
}

fn main() -> Result<()> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let [data_dir, project_id, firestore, auth] = arguments.as_slice() else {
        eprintln!("usage: driver <data dir> <project> <firestore url> <auth url>");
        std::process::exit(2);
    };
    let core = Core::open(CoreConfig {
        data_dir: data_dir.into(),
        firebase: FirebaseConfig { api_key: "demo".to_owned(), project_id: project_id.clone() },
        endpoints: Endpoints { identity: format!("{auth}/identitytoolkit.googleapis.com"), token: format!("{auth}/securetoken.googleapis.com"), firestore: firestore.clone() },
    })?;
    core.mark_ready()?;
    let _subscription = core.subscribe(|event| {
        if let CoreEvent::SignIn(SignInEvent::Failed(code)) = &event {
            eprintln!("sign-in failed: {code}");
        }
        say(&json!({ "event": event }));
    });
    for line in std::io::stdin().lock().lines() {
        let Ok(request) = serde_json::from_str::<Value>(&line?) else { continue };
        let reply = match run(&core, &request) {
            Ok(value) => json!({ "id": request["seq"], "ok": value }),
            Err(error) => json!({ "id": request["seq"], "error": error.to_string() }),
        };
        say(&reply);
    }
    core.stop_engine();
    Ok(())
}
