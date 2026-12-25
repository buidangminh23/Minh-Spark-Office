use crate::error::{CoreError, Result};
use crate::http::send;
use crate::model::{now_ms, SignIn};
use crate::wire::{from_fields, micros};
use crate::CoreConfig;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ring::{aead, agreement, digest, hkdf, rand::SystemRandom};
use serde_json::Value;
use std::time::Duration;

const HOSTED_ORIGIN: &str = "https://office.minhspark.com";
const HKDF_INFO: &[u8] = b"minhspark-office-desktop-login-v2";
const POLL: Duration = Duration::from_secs(2);
const LIFETIME_MS: f64 = 5.0 * 60.0 * 1000.0;
const CLOCK_SKEW_MS: f64 = 60_000.0;
const PUBLIC_KEY_CHARACTERS: usize = 87;

pub(crate) struct Pairing {
    private_key: agreement::EphemeralPrivateKey,
    digest: digest::Digest,
    public_key: String,
}

fn invalid() -> CoreError {
    CoreError::new("auth/desktop-invalid-payload", "sign-in envelope")
}

fn decode(text: &str) -> Result<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(text).map_err(|_| invalid())
}

fn field(envelope: &Value, key: &str) -> Result<Vec<u8>> {
    decode(envelope.get(key).and_then(Value::as_str).ok_or_else(invalid)?)
}

fn google_expiry_ms(token: &str) -> Result<f64> {
    if !token.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.')) {
        return Err(invalid());
    }
    let parts: Vec<&str> = token.split('.').collect();
    let [_, claims, _] = parts.as_slice() else {
        return Err(invalid());
    };
    let claims: Value = serde_json::from_slice(&decode(claims)?).map_err(|_| invalid())?;
    claims.get("email").and_then(Value::as_str).filter(|email| !email.is_empty()).ok_or_else(invalid)?;
    Ok(claims.get("exp").and_then(Value::as_f64).map_or(f64::MAX, |seconds| seconds * 1000.0))
}

impl Pairing {
    pub fn new() -> Result<Self> {
        let failed = |_| CoreError::new("auth/internal-error", "key pair");
        let private_key = agreement::EphemeralPrivateKey::generate(&agreement::ECDH_P256, &SystemRandom::new()).map_err(failed)?;
        let public = private_key.compute_public_key().map_err(failed)?;
        Ok(Self { digest: digest::digest(&digest::SHA256, public.as_ref()), public_key: URL_SAFE_NO_PAD.encode(public.as_ref()), private_key })
    }

    pub fn invitation(&self) -> SignIn {
        let tail: [u8; 4] = self.digest.as_ref()[28..32].try_into().expect("SHA-256 is 32 bytes");
        let code = u32::from_be_bytes(tail) % 1_000_000;
        SignIn { code: format!("{:03} {:03}", code / 1000, code % 1000), url: format!("{HOSTED_ORIGIN}/#desktopLogin=3&key={}", self.public_key) }
    }

    fn document_url(&self, config: &CoreConfig) -> String {
        let id = URL_SAFE_NO_PAD.encode(self.digest.as_ref());
        format!("{}/v1/projects/{}/databases/(default)/documents/desktopLogins/{id}?key={}", config.endpoints.firestore, config.firebase.project_id, config.firebase.api_key)
    }

    fn open(self, envelope: &Value) -> Result<String> {
        let peer = field(envelope, "ephemeralKey")?;
        if URL_SAFE_NO_PAD.encode(&peer).len() != PUBLIC_KEY_CHARACTERS || peer[0] != 4 {
            return Err(invalid());
        }
        let nonce = aead::Nonce::try_assume_unique_for_key(&field(envelope, "iv")?).map_err(|_| invalid())?;
        let mut sealed = field(envelope, "ciphertext")?;
        let salt = hkdf::Salt::new(hkdf::HKDF_SHA256, self.digest.as_ref());
        let key = agreement::agree_ephemeral(self.private_key, &agreement::UnparsedPublicKey::new(&agreement::ECDH_P256, peer), |shared| {
            salt.extract(shared).expand(&[HKDF_INFO], &aead::AES_256_GCM).map(aead::UnboundKey::from)
        });
        let key = aead::LessSafeKey::new(key.map_err(|_| invalid())?.map_err(|_| invalid())?);
        let plain = key.open_in_place(nonce, aead::Aad::from(self.digest.as_ref()), &mut sealed).map_err(|_| invalid())?;
        String::from_utf8(plain.to_vec()).map_err(|_| invalid())
    }

    pub async fn wait_for_token(self, http: &reqwest::Client, config: &CoreConfig) -> Result<String> {
        let started = now_ms();
        let url = self.document_url(config);
        let document = loop {
            tokio::time::sleep(POLL).await;
            if now_ms() - started >= LIFETIME_MS {
                return Err(CoreError::new("auth/desktop-timeout", "sign-in"));
            }
            if let Ok(document) = send(http.get(&url)).await {
                break document;
            }
        };
        let _ = send(http.delete(&url)).await;
        let envelope = from_fields(document.get("fields").cloned().unwrap_or(Value::Null))?;
        let created = micros(envelope.get("createdAt").and_then(Value::as_str).unwrap_or_default()) as f64 / 1000.0;
        if created < started - CLOCK_SKEW_MS || created > started + LIFETIME_MS + CLOCK_SKEW_MS {
            return Err(invalid());
        }
        let token = self.open(&envelope)?;
        if google_expiry_ms(&token)? < now_ms() {
            return Err(CoreError::new("auth/desktop-timeout", "sign-in"));
        }
        Ok(token)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn seal(public_key: &str, text: &str) -> Value {
        let peer = URL_SAFE_NO_PAD.decode(public_key).unwrap();
        let salt = digest::digest(&digest::SHA256, &peer);
        let private = agreement::EphemeralPrivateKey::generate(&agreement::ECDH_P256, &SystemRandom::new()).unwrap();
        let public = URL_SAFE_NO_PAD.encode(private.compute_public_key().unwrap().as_ref());
        let key = agreement::agree_ephemeral(private, &agreement::UnparsedPublicKey::new(&agreement::ECDH_P256, peer), |shared| {
            aead::UnboundKey::from(hkdf::Salt::new(hkdf::HKDF_SHA256, salt.as_ref()).extract(shared).expand(&[HKDF_INFO], &aead::AES_256_GCM).unwrap())
        })
        .unwrap();
        let mut sealed = text.as_bytes().to_vec();
        aead::LessSafeKey::new(key).seal_in_place_append_tag(aead::Nonce::assume_unique_for_key([7; 12]), aead::Aad::from(salt.as_ref()), &mut sealed).unwrap();
        json!({ "ephemeralKey": public, "iv": URL_SAFE_NO_PAD.encode([7; 12]), "ciphertext": URL_SAFE_NO_PAD.encode(sealed) })
    }

    #[test]
    fn only_the_inviting_app_opens_the_envelope() {
        let pairing = Pairing::new().unwrap();
        let invitation = pairing.invitation();
        assert!(invitation.url.starts_with("https://office.minhspark.com/#desktopLogin=3&key=B"));
        assert_eq!((invitation.code.len(), pairing.public_key.len()), (7, PUBLIC_KEY_CHARACTERS));
        let envelope = seal(&pairing.public_key, "token");
        assert!(Pairing::new().unwrap().open(&envelope).is_err());
        assert_eq!(pairing.open(&envelope).unwrap(), "token");
    }

    #[test]
    fn google_tokens_need_an_email() {
        let token = |claims: Value| format!("a.{}.c", URL_SAFE_NO_PAD.encode(claims.to_string()));
        assert_eq!(google_expiry_ms(&token(json!({ "email": "a@b.c", "exp": 5 }))).unwrap(), 5000.0);
        assert!(google_expiry_ms(&token(json!({ "exp": 5 }))).is_err());
        assert!(google_expiry_ms("a.b").is_err());
    }
}
