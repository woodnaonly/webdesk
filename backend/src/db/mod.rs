use chrono::{DateTime, SecondsFormat, Utc};

pub mod audit;
pub mod cache;
pub mod invites;
pub mod migrations;
pub mod pool;
pub mod sessions;
pub mod settings;
pub mod shares;
pub mod uploads_gc;

pub use audit::*;
pub use cache::*;
pub use invites::*;
pub use migrations::*;
pub use pool::*;
pub use sessions::*;
pub use settings::*;
pub use shares::*;
pub use uploads_gc::*;

/// Format a UTC timestamp as fixed-width RFC 3339 with millisecond precision (`YYYY-MM-DDTHH:MM:SS.mmmZ`)
/// so lexicographical SQLite `TEXT` comparisons (`<=`, `>`, `ORDER BY`) are always exact and unambiguous.
pub fn format_utc_rfc3339(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// Return current UTC time formatted as fixed-width RFC 3339 milliseconds (`Z`).
pub fn utc_now_rfc3339() -> String {
    format_utc_rfc3339(Utc::now())
}
