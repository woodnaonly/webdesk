use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use argon2::{
    password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Argon2,
};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use chrono::{Duration, Utc};
use jsonwebtoken::{decode, encode, Algorithm, DecodingKey, EncodingKey, Header, Validation};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::{AppError, AppResult};
use std::{sync::Arc, time::Duration as StdDuration};
use tokio::sync::Semaphore;
use zeroize::Zeroizing;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Claims {
    pub sub: String,
    pub username: String,
    pub exp: u64,
    pub iat: u64,
    #[serde(default)]
    pub ver: i64,
}

/// Hash a plaintext password using Argon2id with a cryptographically random salt.
pub fn hash_password(password: &str) -> AppResult<String> {
    let salt = SaltString::generate(&mut OsRng);
    let argon2 = Argon2::default();
    argon2
        .hash_password(password.as_bytes(), &salt)
        .map(|hash| hash.to_string())
        .map_err(|e| AppError::Internal(format!("password hashing failed: {e}")))
}

/// Offload CPU-heavy Argon2id password hashing onto Tokio's blocking thread pool.
pub async fn hash_password_async(password: String) -> AppResult<String> {
    tokio::task::spawn_blocking(move || {
        let secret = Zeroizing::new(password);
        hash_password(&secret)
    })
    .await
    .map_err(|e| AppError::Internal(format!("password hashing task panicked: {e}")))?
}

/// Acquire an Argon2id concurrency permit with timeout before running `hash_password` on `spawn_blocking`.
pub async fn hash_password_with_semaphore(
    password: String,
    semaphore: Arc<Semaphore>,
    timeout: StdDuration,
) -> AppResult<String> {
    let permit = tokio::time::timeout(timeout, semaphore.acquire_owned())
        .await
        .map_err(|_| AppError::too_many_requests_with_retry_after("认证服务繁忙，请稍后再试", 5))?
        .map_err(|_| AppError::Internal("argon2 semaphore closed".to_string()))?;

    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let secret = Zeroizing::new(password);
        hash_password(&secret)
    })
    .await
    .map_err(|e| AppError::Internal(format!("password hashing task panicked: {e}")))?
}

/// Verify a plaintext password against a stored Argon2id PHC hash string.
pub fn verify_password(password: &str, password_hash: &str) -> AppResult<bool> {
    let parsed_hash = PasswordHash::new(password_hash)
        .map_err(|e| AppError::Internal(format!("invalid password hash format: {e}")))?;
    Ok(Argon2::default()
        .verify_password(password.as_bytes(), &parsed_hash)
        .is_ok())
}

/// Offload CPU-heavy Argon2id password verification onto Tokio's blocking thread pool.
pub async fn verify_password_async(password: String, password_hash: String) -> AppResult<bool> {
    tokio::task::spawn_blocking(move || {
        let secret = Zeroizing::new(password);
        verify_password(&secret, &password_hash)
    })
    .await
    .map_err(|e| AppError::Internal(format!("password verification task panicked: {e}")))?
}

/// Acquire an Argon2id concurrency permit with timeout before running `verify_password` on `spawn_blocking`.
pub async fn verify_password_with_semaphore(
    password: String,
    password_hash: String,
    semaphore: Arc<Semaphore>,
    timeout: StdDuration,
) -> AppResult<bool> {
    let permit = tokio::time::timeout(timeout, semaphore.acquire_owned())
        .await
        .map_err(|_| AppError::too_many_requests_with_retry_after("认证服务繁忙，请稍后再试", 5))?
        .map_err(|_| AppError::Internal("argon2 semaphore closed".to_string()))?;

    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let secret = Zeroizing::new(password);
        verify_password(&secret, &password_hash)
    })
    .await
    .map_err(|e| AppError::Internal(format!("password verification task panicked: {e}")))?
}

/// Sign an HS256 JWT containing user ID (`sub`), `username`, `ver` (`token_version`), `iat`, and `exp`.
pub fn sign_jwt(
    user_id: &str,
    username: &str,
    secret: &str,
    expires_days: i64,
) -> AppResult<String> {
    sign_jwt_with_version(user_id, username, 0, secret, expires_days)
}

/// Sign an HS256 JWT pinned to a specific `token_version`.
pub fn sign_jwt_with_version(
    user_id: &str,
    username: &str,
    token_version: i64,
    secret: &str,
    expires_days: i64,
) -> AppResult<String> {
    let now = Utc::now();
    let clamped_days = expires_days.clamp(1, 365);
    let exp = now + Duration::days(clamped_days);
    let claims = Claims {
        sub: user_id.to_string(),
        username: username.to_string(),
        iat: now.timestamp().max(0) as u64,
        exp: exp.timestamp().max(0) as u64,
        ver: token_version,
    };

    encode(
        &Header::new(Algorithm::HS256),
        &claims,
        &EncodingKey::from_secret(secret.as_bytes()),
    )
    .map_err(|e| AppError::Internal(format!("JWT sign failed: {e}")))
}

/// Verify an HS256 JWT and extract its claims.
pub fn verify_jwt(token: &str, secret: &str) -> AppResult<Claims> {
    let mut validation = Validation::new(Algorithm::HS256);
    validation.validate_exp = true;
    decode::<Claims>(
        token,
        &DecodingKey::from_secret(secret.as_bytes()),
        &validation,
    )
    .map(|data| data.claims)
    .map_err(|_| AppError::Unauthorized("未登录或登录已过期".to_string()))
}

/// Verify an HS256 JWT against `primary_secret`, falling back to `previous_secret` during key rotation.
pub fn verify_jwt_with_fallback(
    token: &str,
    primary_secret: &str,
    previous_secret: Option<&str>,
) -> AppResult<Claims> {
    match verify_jwt(token, primary_secret) {
        Ok(claims) => Ok(claims),
        Err(primary_err) => {
            if let Some(prev) = previous_secret.filter(|p| !p.is_empty() && *p != primary_secret) {
                verify_jwt(token, prev).or(Err(primary_err))
            } else {
                Err(primary_err)
            }
        }
    }
}

const V2_SECRET_PREFIX: &str = "v2:";
const V2_SECRET_KEY_DOMAIN: &[u8] = b"webdesk:aes-256-gcm:secret:v2\0";

/// Derive a 32-byte AES-256 key from an arbitrary secret string via SHA-256 (v1 legacy).
fn derive_aes_key(encryption_key: &str) -> Zeroizing<[u8; 32]> {
    let mut hasher = Sha256::new();
    hasher.update(encryption_key.as_bytes());
    let digest = hasher.finalize();
    let mut key = Zeroizing::new([0u8; 32]);
    key.copy_from_slice(&digest);
    key
}

/// Derive a domain-separated 32-byte AES-256 key for `v2:` AAD-bound secrets.
fn derive_aes_key_v2(encryption_key: &str) -> Zeroizing<[u8; 32]> {
    let mut hasher = Sha256::new();
    hasher.update(V2_SECRET_KEY_DOMAIN);
    hasher.update((encryption_key.len() as u64).to_le_bytes());
    hasher.update(encryption_key.as_bytes());
    let digest = hasher.finalize();
    let mut key = Zeroizing::new([0u8; 32]);
    key.copy_from_slice(&digest);
    key
}

/// Encrypt a secret string using AES-256-GCM with a fresh random 12-byte nonce (v1 without AAD).
/// Returns `(ciphertext_base64, nonce_base64)`.
pub fn encrypt_secret(plaintext: &str, encryption_key: &str) -> AppResult<(String, String)> {
    let key_bytes = derive_aes_key(encryption_key);
    let cipher = Aes256Gcm::new_from_slice(key_bytes.as_ref())
        .map_err(|e| AppError::Internal(format!("AES key init failed: {e}")))?;

    let mut nonce_bytes = [0u8; 12];
    OsRng.fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);

    let ciphertext = cipher
        .encrypt(nonce, plaintext.as_bytes())
        .map_err(|e| AppError::Internal(format!("AES encryption failed: {e}")))?;

    Ok((BASE64.encode(ciphertext), BASE64.encode(nonce_bytes)))
}

/// Decrypt a Base64-encoded AES-256-GCM ciphertext and 12-byte nonce back into UTF-8 plaintext (v1).
pub fn decrypt_secret(
    ciphertext_b64: &str,
    nonce_b64: &str,
    encryption_key: &str,
) -> AppResult<String> {
    let key_bytes = derive_aes_key(encryption_key);
    let cipher = Aes256Gcm::new_from_slice(key_bytes.as_ref())
        .map_err(|e| AppError::Internal(format!("AES key init failed: {e}")))?;

    let ciphertext = BASE64
        .decode(ciphertext_b64)
        .map_err(|e| AppError::Internal(format!("invalid ciphertext base64: {e}")))?;
    let nonce_vec = BASE64
        .decode(nonce_b64)
        .map_err(|e| AppError::Internal(format!("invalid nonce base64: {e}")))?;

    if nonce_vec.len() != 12 {
        return Err(AppError::Internal(
            "invalid AES-GCM nonce length".to_string(),
        ));
    }
    let nonce = Nonce::from_slice(&nonce_vec);

    let plaintext_bytes = Zeroizing::new(
        cipher
            .decrypt(nonce, ciphertext.as_ref())
            .map_err(|e| AppError::Internal(format!("AES decryption failed: {e}")))?,
    );

    String::from_utf8(plaintext_bytes.to_vec())
        .map_err(|e| AppError::Internal(format!("decrypted secret is not UTF-8: {e}")))
}

/// Encrypt a secret string using domain-separated AES-256-GCM bound to `aad` (e.g. `user_id` bytes),
/// returning `("v2:" + ciphertext_base64, nonce_base64)`.
pub fn encrypt_secret_with_aad(
    plaintext: &str,
    encryption_key: &str,
    aad: &[u8],
) -> AppResult<(String, String)> {
    let key_bytes = derive_aes_key_v2(encryption_key);
    let cipher = Aes256Gcm::new_from_slice(key_bytes.as_ref())
        .map_err(|e| AppError::Internal(format!("AES v2 key init failed: {e}")))?;

    let mut nonce_bytes = [0u8; 12];
    OsRng.fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);

    let ciphertext = cipher
        .encrypt(
            nonce,
            Payload {
                msg: plaintext.as_bytes(),
                aad,
            },
        )
        .map_err(|e| AppError::Internal(format!("AES v2 encryption failed: {e}")))?;

    Ok((
        format!("{V2_SECRET_PREFIX}{}", BASE64.encode(ciphertext)),
        BASE64.encode(nonce_bytes),
    ))
}

/// Decrypt a secret encrypted with `encrypt_secret_with_aad` (`v2:` prefix + AAD verification),
/// falling back smoothly to legacy `decrypt_secret` when no `v2:` prefix is present.
pub fn decrypt_secret_with_aad(
    ciphertext_b64: &str,
    nonce_b64: &str,
    encryption_key: &str,
    aad: &[u8],
) -> AppResult<String> {
    let Some(v2_b64) = ciphertext_b64.strip_prefix(V2_SECRET_PREFIX) else {
        return decrypt_secret(ciphertext_b64, nonce_b64, encryption_key);
    };

    let key_bytes = derive_aes_key_v2(encryption_key);
    let cipher = Aes256Gcm::new_from_slice(key_bytes.as_ref())
        .map_err(|e| AppError::Internal(format!("AES v2 key init failed: {e}")))?;

    let ciphertext = BASE64
        .decode(v2_b64)
        .map_err(|e| AppError::Internal(format!("invalid v2 ciphertext base64: {e}")))?;
    let nonce_vec = BASE64
        .decode(nonce_b64)
        .map_err(|e| AppError::Internal(format!("invalid nonce base64: {e}")))?;

    if nonce_vec.len() != 12 {
        return Err(AppError::Internal(
            "invalid AES-GCM nonce length".to_string(),
        ));
    }
    let nonce = Nonce::from_slice(&nonce_vec);

    let plaintext_bytes = Zeroizing::new(
        cipher
            .decrypt(
                nonce,
                Payload {
                    msg: ciphertext.as_ref(),
                    aad,
                },
            )
            .map_err(|e| AppError::Internal(format!("AES v2 decryption failed: {e}")))?,
    );

    String::from_utf8(plaintext_bytes.to_vec())
        .map_err(|e| AppError::Internal(format!("decrypted secret is not UTF-8: {e}")))
}

/// Decrypt a secret into a `Zeroizing<String>` so callers automatically wipe plaintext secrets on drop.
pub fn decrypt_secret_with_aad_zeroizing(
    ciphertext_b64: &str,
    nonce_b64: &str,
    encryption_key: &str,
    aad: &[u8],
) -> AppResult<Zeroizing<String>> {
    decrypt_secret_with_aad(ciphertext_b64, nonce_b64, encryption_key, aad).map(Zeroizing::new)
}

/// Decrypt a secret with primary key (and optional previous rotation key fallback).
/// Returns `(plaintext, needs_reencrypt)` where `needs_reencrypt` is `true` if the ciphertext
/// was legacy v1 (without `v2:` prefix) or was decrypted using `previous_key`.
pub fn decrypt_secret_with_aad_fallback_zeroizing(
    ciphertext_b64: &str,
    nonce_b64: &str,
    primary_key: &str,
    previous_key: Option<&str>,
    aad: &[u8],
) -> AppResult<(Zeroizing<String>, bool)> {
    let is_legacy_v1 = !ciphertext_b64.starts_with(V2_SECRET_PREFIX);
    match decrypt_secret_with_aad_zeroizing(ciphertext_b64, nonce_b64, primary_key, aad) {
        Ok(plain) => Ok((plain, is_legacy_v1)),
        Err(primary_err) => {
            if let Some(prev) = previous_key.filter(|p| !p.is_empty() && *p != primary_key) {
                let plain = decrypt_secret_with_aad_zeroizing(ciphertext_b64, nonce_b64, prev, aad)
                    .map_err(|_| primary_err)?;
                Ok((plain, true))
            } else {
                Err(primary_err)
            }
        }
    }
}

/// Produce a masked representation of an API key (e.g. `sk-****a1b2`) for safe display.
pub fn mask_api_key(api_key: &str) -> String {
    let trimmed = api_key.trim();
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 6 {
        return "****".to_string();
    }
    let prefix: String = chars.iter().take(3).collect();
    let suffix: String = chars.iter().skip(chars.len() - 4).collect();
    format!("{prefix}****{suffix}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_password_hash_and_verify() {
        let hash = hash_password("Password123!").expect("hash should succeed");
        assert!(hash.starts_with("$argon2id$"));
        assert!(verify_password("Password123!", &hash).unwrap());
        assert!(!verify_password("WrongPassword", &hash).unwrap());
    }

    #[test]
    fn test_jwt_sign_and_verify_with_version() {
        let secret = "test-jwt-secret-key-with-more-than-32-bytes";
        let token =
            sign_jwt_with_version("user-123", "alice", 3, secret, 7).expect("sign should succeed");
        let claims = verify_jwt(&token, secret).expect("verify should succeed");
        assert_eq!(claims.sub, "user-123");
        assert_eq!(claims.username, "alice");
        assert_eq!(claims.ver, 3);
        assert!(verify_jwt(&token, "wrong-secret").is_err());
    }

    #[test]
    fn test_aes_gcm_encrypt_decrypt() {
        let key = "test-encryption-key";
        let secret = "sk-proj-1234567890abcdef";
        let (ct1, nonce1) = encrypt_secret(secret, key).expect("encrypt 1");
        let (ct2, nonce2) = encrypt_secret(secret, key).expect("encrypt 2");
        assert_ne!(nonce1, nonce2);
        assert_ne!(ct1, ct2);

        let dec = decrypt_secret(&ct1, &nonce1, key).expect("decrypt");
        assert_eq!(dec, secret);
        assert!(decrypt_secret(&ct1, &nonce1, "wrong-key").is_err());
    }

    #[test]
    fn test_mask_api_key() {
        assert_eq!(mask_api_key("sk-12345678a1b2"), "sk-****a1b2");
        assert_eq!(mask_api_key("short"), "****");
    }

    #[test]
    fn test_aes_gcm_v2_aad_binding_and_v1_legacy_fallback() {
        let key = "test-encryption-key-for-v2-aad";
        let secret = "sk-proj-aad-bound-secret-9999";

        let (v2_ct, v2_nonce) =
            encrypt_secret_with_aad(secret, key, b"user-alice").expect("v2 encrypt");
        assert!(v2_ct.starts_with("v2:"));

        // Matching AAD decrypts cleanly
        let dec_ok =
            decrypt_secret_with_aad(&v2_ct, &v2_nonce, key, b"user-alice").expect("v2 decrypt");
        assert_eq!(dec_ok, secret);

        // Mismatched AAD (cross-user ciphertext swap) MUST fail
        assert!(decrypt_secret_with_aad(&v2_ct, &v2_nonce, key, b"user-bob").is_err());

        // Legacy v1 ciphertext without `v2:` prefix falls back seamlessly
        let (v1_ct, v1_nonce) = encrypt_secret(secret, key).expect("v1 encrypt");
        assert!(!v1_ct.starts_with("v2:"));
        let dec_legacy =
            decrypt_secret_with_aad(&v1_ct, &v1_nonce, key, b"user-alice").expect("v1 fallback");
        assert_eq!(dec_legacy, secret);
    }
}
