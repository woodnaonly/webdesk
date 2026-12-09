use rand::{rngs::OsRng, RngCore};
use sqlx::{FromRow, Sqlite, SqlitePool, Transaction};

use crate::models::{AdminInviteCodeItem, AdminInviteStatus, InviteCodeRow};

#[derive(Debug, FromRow)]
struct InviteUsabilityRow {
    id: String,
    used_at: Option<String>,
    revoked_at: Option<String>,
    expires_at: Option<String>,
}

/// 32 unambiguous uppercase alphanumeric characters (excludes 0, O, 1, I).
pub const INVITE_CODE_CHARSET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
pub const INVITE_CODE_PREFIX: &str = "WD";
pub const INVITE_CODE_GROUPS: usize = 3;
pub const INVITE_CODE_GROUP_LEN: usize = 4;
pub const MAX_INVITE_CODE_INPUT_LEN: usize = 64;

/// Generate a cryptographically random invite code in `WD-XXXX-XXXX-XXXX` format using `OsRng`.
/// Since `INVITE_CODE_CHARSET.len() == 32` is a power of two, masking 5 bits (`b & 0x1F`) is
/// strictly uniform with zero modulo bias.
pub fn generate_invite_code() -> String {
    let mut random_bytes = [0u8; INVITE_CODE_GROUPS * INVITE_CODE_GROUP_LEN];
    OsRng.fill_bytes(&mut random_bytes);

    let mut code = String::with_capacity(
        INVITE_CODE_PREFIX.len() + INVITE_CODE_GROUPS * (INVITE_CODE_GROUP_LEN + 1),
    );
    code.push_str(INVITE_CODE_PREFIX);
    for group in 0..INVITE_CODE_GROUPS {
        code.push('-');
        let start = group * INVITE_CODE_GROUP_LEN;
        for &byte in &random_bytes[start..start + INVITE_CODE_GROUP_LEN] {
            let idx = (byte & 0x1F) as usize;
            code.push(INVITE_CODE_CHARSET[idx] as char);
        }
    }
    code
}

/// Normalize user-submitted invite codes by stripping all whitespace and uppercasing ASCII letters.
pub fn normalize_invite_code(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_whitespace())
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

/// Fast lexical sanity check before querying SQLite.
pub fn is_plausible_invite_code(normalized: &str) -> bool {
    !normalized.is_empty()
        && normalized.len() <= MAX_INVITE_CODE_INPUT_LEN
        && normalized
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// Compute effective invite code status with priority:
/// `used` > `revoked` > `expired` > `available`.
pub fn compute_invite_status(
    used_at: Option<&str>,
    revoked_at: Option<&str>,
    expires_at: Option<&str>,
    now: &str,
) -> AdminInviteStatus {
    if used_at.is_some() {
        AdminInviteStatus::Used
    } else if revoked_at.is_some() {
        AdminInviteStatus::Revoked
    } else if expires_at.is_some_and(|exp| exp <= now) {
        AdminInviteStatus::Expired
    } else {
        AdminInviteStatus::Available
    }
}

pub fn invite_row_to_item(row: InviteCodeRow, now: &str) -> AdminInviteCodeItem {
    let status = compute_invite_status(
        row.used_at.as_deref(),
        row.revoked_at.as_deref(),
        row.expires_at.as_deref(),
        now,
    );
    AdminInviteCodeItem {
        id: row.id,
        code: row.code,
        status,
        note: row.note,
        created_by_user_id: row.created_by_user_id,
        created_by_username: row.created_by_username,
        used_by_user_id: row.used_by_user_id,
        used_by_username: row.used_by_username,
        used_at: row.used_at,
        expires_at: row.expires_at,
        revoked_at: row.revoked_at,
        revoked_by_username: row.revoked_by_username,
        created_at: row.created_at,
    }
}

/// Read-only fast pre-check before Argon2 password hashing.
pub async fn is_invite_code_usable_readonly(
    pool: &SqlitePool,
    normalized_code: &str,
    now: &str,
) -> Result<bool, sqlx::Error> {
    let row: Option<InviteUsabilityRow> = sqlx::query_as(
        r#"
        SELECT id, used_at, revoked_at, expires_at
        FROM invite_codes
        WHERE code = ?1
        LIMIT 1
        "#,
    )
    .bind(normalized_code)
    .fetch_optional(pool)
    .await?;

    Ok(row.is_some_and(|r| {
        !r.id.is_empty()
            && compute_invite_status(
                r.used_at.as_deref(),
                r.revoked_at.as_deref(),
                r.expires_at.as_deref(),
                now,
            ) == AdminInviteStatus::Available
    }))
}

/// Find an invite code inside a write transaction and verify it is currently usable
/// (exists, not used, not revoked, not expired). Returns its primary key `id` if valid.
pub async fn find_usable_invite_id_tx(
    tx: &mut Transaction<'_, Sqlite>,
    normalized_code: &str,
    now: &str,
) -> Result<Option<String>, sqlx::Error> {
    let row: Option<InviteUsabilityRow> = sqlx::query_as(
        r#"
        SELECT id, used_at, revoked_at, expires_at
        FROM invite_codes
        WHERE code = ?1
        LIMIT 1
        "#,
    )
    .bind(normalized_code)
    .fetch_optional(&mut **tx)
    .await?;

    let Some(row) = row else {
        return Ok(None);
    };
    if compute_invite_status(
        row.used_at.as_deref(),
        row.revoked_at.as_deref(),
        row.expires_at.as_deref(),
        now,
    ) != AdminInviteStatus::Available
    {
        return Ok(None);
    }
    Ok(Some(row.id))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_generate_and_normalize_invite_code() {
        let code = generate_invite_code();
        assert_eq!(code.len(), 17);
        assert!(code.starts_with("WD-"));
        let parts: Vec<&str> = code.split('-').collect();
        assert_eq!(parts.len(), 4);
        assert_eq!(parts[0], "WD");
        for group in &parts[1..] {
            assert_eq!(group.len(), 4);
            assert!(group.bytes().all(|b| INVITE_CODE_CHARSET.contains(&b)));
            assert!(!group.contains(['0', 'O', '1', 'I']));
        }

        assert_eq!(
            normalize_invite_code("  wd-ab23 - cd45\t-ef67 \n"),
            "WD-AB23-CD45-EF67"
        );
        assert!(is_plausible_invite_code(&code));
        assert!(!is_plausible_invite_code(""));
        assert!(!is_plausible_invite_code("WD-BAD_CHAR"));
    }

    #[test]
    fn test_invite_status_priority() {
        let now = "2026-06-01T00:00:00.000Z";
        let past = "2026-05-01T00:00:00.000Z";
        let future = "2026-07-01T00:00:00.000Z";

        assert_eq!(
            compute_invite_status(Some(past), Some(past), Some(past), now),
            AdminInviteStatus::Used
        );
        assert_eq!(
            compute_invite_status(None, Some(past), Some(past), now),
            AdminInviteStatus::Revoked
        );
        assert_eq!(
            compute_invite_status(None, None, Some(past), now),
            AdminInviteStatus::Expired
        );
        assert_eq!(
            compute_invite_status(None, None, Some(now), now),
            AdminInviteStatus::Expired
        );
        assert_eq!(
            compute_invite_status(None, None, Some(future), now),
            AdminInviteStatus::Available
        );
        assert_eq!(
            compute_invite_status(None, None, None, now),
            AdminInviteStatus::Available
        );
    }
}
