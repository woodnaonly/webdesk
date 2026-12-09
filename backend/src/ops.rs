use std::{
    fmt,
    io::{self, BufRead, Write},
    path::{Path, PathBuf},
    str::FromStr,
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc, Arc, Mutex, OnceLock,
    },
    time::{Duration, Instant},
};

use rand::{rngs::OsRng, RngCore};
use serde_json::{Map, Value};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use tracing::{
    field::{Field, Visit},
    span, Event, Subscriber,
};
use tracing_subscriber::{
    fmt::MakeWriter,
    layer::{Context, SubscriberExt},
    registry::LookupSpan,
    util::SubscriberInitExt,
    Layer,
};
use zeroize::Zeroizing;

use crate::{config::AppConfig, crypto, db};

pub use crate::db::resolve_sqlite_file_path;

const ENV_EXAMPLE_TEMPLATE: &str = include_str!("../../.env.example");
const ASYNC_LOG_CHANNEL_CAPACITY: usize = 4096;

enum LogCmd {
    Write(Vec<u8>),
    Flush(mpsc::SyncSender<()>),
}

enum LogBackend {
    Async(mpsc::SyncSender<LogCmd>),
    SyncFallback(Mutex<Box<dyn Write + Send>>),
}

/// Reusable bounded non-blocking log dispatcher with deterministic flush barrier,
/// dropped-message counter, and synchronous write fallback if the background thread cannot be spawned.
pub struct AsyncLogDispatcher {
    backend: LogBackend,
    dropped: Arc<AtomicU64>,
}

impl AsyncLogDispatcher {
    pub fn spawn<W>(sink: W, capacity: usize, thread_name: &str) -> Self
    where
        W: Write + Send + 'static,
    {
        let (tx, rx) = mpsc::sync_channel::<LogCmd>(capacity.max(1));
        let dropped = Arc::new(AtomicU64::new(0));
        let sink_slot: Arc<Mutex<Option<Box<dyn Write + Send>>>> =
            Arc::new(Mutex::new(Some(Box::new(sink))));
        let thread_slot = Arc::clone(&sink_slot);

        match std::thread::Builder::new()
            .name(thread_name.to_string())
            .spawn(move || {
                let mut writer = match thread_slot.lock().unwrap_or_else(|e| e.into_inner()).take()
                {
                    Some(w) => w,
                    None => return,
                };
                for cmd in rx {
                    match cmd {
                        LogCmd::Write(chunk) => {
                            let _ = writer.write_all(&chunk);
                        }
                        LogCmd::Flush(ack) => {
                            let _ = writer.flush();
                            let _ = ack.send(());
                        }
                    }
                }
                let _ = writer.flush();
            }) {
            Ok(_) => Self {
                backend: LogBackend::Async(tx),
                dropped,
            },
            Err(_) => {
                let fallback_writer = sink_slot
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .take()
                    .unwrap_or_else(|| Box::new(StderrSink));
                Self {
                    backend: LogBackend::SyncFallback(Mutex::new(fallback_writer)),
                    dropped,
                }
            }
        }
    }

    pub fn try_write(&self, bytes: Vec<u8>) -> bool {
        match &self.backend {
            LogBackend::Async(tx) => match tx.try_send(LogCmd::Write(bytes)) {
                Ok(()) => true,
                Err(mpsc::TrySendError::Full(_)) => {
                    self.dropped.fetch_add(1, Ordering::Relaxed);
                    false
                }
                Err(mpsc::TrySendError::Disconnected(LogCmd::Write(returned))) => {
                    // Fallback directly to stderr if background writer exited unexpectedly
                    let mut fallback = StderrSink;
                    let _ = fallback.write_all(&returned);
                    let _ = fallback.flush();
                    true
                }
                Err(mpsc::TrySendError::Disconnected(_)) => false,
            },
            LogBackend::SyncFallback(mtx) => {
                let mut writer = mtx.lock().unwrap_or_else(|e| e.into_inner());
                let ok = writer.write_all(&bytes).is_ok();
                let _ = writer.flush();
                ok
            }
        }
    }

    pub fn flush(&self, timeout: Duration) -> bool {
        let tx = match &self.backend {
            LogBackend::Async(tx) => tx,
            LogBackend::SyncFallback(mtx) => {
                let mut writer = mtx.lock().unwrap_or_else(|e| e.into_inner());
                return writer.flush().is_ok();
            }
        };

        let deadline = Instant::now() + timeout;
        let (ack_tx, ack_rx) = mpsc::sync_channel::<()>(1);
        let mut cmd = LogCmd::Flush(ack_tx);

        loop {
            match tx.try_send(cmd) {
                Ok(()) => break,
                Err(mpsc::TrySendError::Full(returned)) => {
                    cmd = returned;
                    let now = Instant::now();
                    if now >= deadline {
                        return false;
                    }
                    let sleep_for = (deadline - now).min(Duration::from_millis(5));
                    std::thread::sleep(sleep_for);
                }
                Err(mpsc::TrySendError::Disconnected(_)) => return false,
            }
        }

        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return ack_rx.try_recv().is_ok();
        }
        ack_rx.recv_timeout(remaining).is_ok()
    }

    pub fn dropped_count(&self) -> u64 {
        self.dropped.load(Ordering::Relaxed)
    }
}

struct StderrSink;

impl Write for StderrSink {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let stderr = io::stderr();
        let mut handle = stderr.lock();
        handle.write(buf)
    }

    fn write_all(&mut self, buf: &[u8]) -> io::Result<()> {
        let stderr = io::stderr();
        let mut handle = stderr.lock();
        handle.write_all(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        let stderr = io::stderr();
        let mut handle = stderr.lock();
        handle.flush()
    }
}

static ASYNC_STDERR_DISPATCHER: OnceLock<AsyncLogDispatcher> = OnceLock::new();

/// Single background writer thread for both `LOG_FORMAT=text` and `LOG_FORMAT=json`,
/// unifying output onto `stderr` and avoiding synchronous `stderr().lock()` contention on Tokio workers.
fn async_stderr_dispatcher() -> &'static AsyncLogDispatcher {
    ASYNC_STDERR_DISPATCHER.get_or_init(|| {
        AsyncLogDispatcher::spawn(StderrSink, ASYNC_LOG_CHANNEL_CAPACITY, "webdesk-log-writer")
    })
}

fn enqueue_stderr_bytes(bytes: Vec<u8>) {
    let _ = async_stderr_dispatcher().try_write(bytes);
}

/// Flush all queued asynchronous stderr log records up to `timeout`.
/// Returns `true` if the writer thread acknowledged the flush barrier before timeout (or was never started).
pub fn flush_logs(timeout: Duration) -> bool {
    let Some(dispatcher) = ASYNC_STDERR_DISPATCHER.get() else {
        return true;
    };
    dispatcher.flush(timeout)
}

/// Total log records dropped because the global async stderr writer channel was full.
pub fn logs_dropped_total() -> u64 {
    ASYNC_STDERR_DISPATCHER
        .get()
        .map(AsyncLogDispatcher::dropped_count)
        .unwrap_or(0)
}

#[derive(Clone, Copy, Default)]
struct NonBlockingStderrMakeWriter;

struct NonBlockingStderrWriter {
    buf: Vec<u8>,
}

impl Write for NonBlockingStderrWriter {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.buf.extend_from_slice(data);
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        if !self.buf.is_empty() {
            let payload = std::mem::take(&mut self.buf);
            enqueue_stderr_bytes(payload);
        }
        Ok(())
    }
}

impl Drop for NonBlockingStderrWriter {
    fn drop(&mut self) {
        if !self.buf.is_empty() {
            let payload = std::mem::take(&mut self.buf);
            enqueue_stderr_bytes(payload);
        }
    }
}

impl<'a> MakeWriter<'a> for NonBlockingStderrMakeWriter {
    type Writer = NonBlockingStderrWriter;

    fn make_writer(&'a self) -> Self::Writer {
        NonBlockingStderrWriter {
            buf: Vec::with_capacity(256),
        }
    }
}

struct JsonFieldVisitor {
    message: Option<String>,
    fields: Map<String, Value>,
}

impl JsonFieldVisitor {
    fn new() -> Self {
        Self {
            message: None,
            fields: Map::new(),
        }
    }
}

impl Visit for JsonFieldVisitor {
    fn record_debug(&mut self, field: &Field, value: &dyn fmt::Debug) {
        let formatted = format!("{value:?}");
        if field.name() == "message" {
            self.message = Some(formatted);
        } else {
            self.fields
                .insert(field.name().to_string(), Value::String(formatted));
        }
    }

    fn record_str(&mut self, field: &Field, value: &str) {
        if field.name() == "message" {
            self.message = Some(value.to_string());
        } else {
            self.fields
                .insert(field.name().to_string(), Value::String(value.to_string()));
        }
    }

    fn record_i64(&mut self, field: &Field, value: i64) {
        self.fields
            .insert(field.name().to_string(), Value::from(value));
    }

    fn record_u64(&mut self, field: &Field, value: u64) {
        self.fields
            .insert(field.name().to_string(), Value::from(value));
    }

    fn record_bool(&mut self, field: &Field, value: bool) {
        self.fields
            .insert(field.name().to_string(), Value::from(value));
    }

    fn record_f64(&mut self, field: &Field, value: f64) {
        if let Some(num) = serde_json::Number::from_f64(value) {
            self.fields
                .insert(field.name().to_string(), Value::Number(num));
        }
    }
}

#[derive(Debug, Default)]
struct JsonSpanFields(Map<String, Value>);

fn record_span_attributes<S>(attrs: &span::Attributes<'_>, id: &span::Id, ctx: &Context<'_, S>)
where
    S: Subscriber + for<'a> LookupSpan<'a>,
{
    if let Some(span) = ctx.span(id) {
        let mut visitor = JsonFieldVisitor::new();
        attrs.record(&mut visitor);
        let mut fields = visitor.fields;
        if let Some(msg) = visitor.message {
            fields.insert("message".to_string(), Value::String(msg));
        }
        span.extensions_mut().insert(JsonSpanFields(fields));
    }
}

fn record_span_values<S>(id: &span::Id, values: &span::Record<'_>, ctx: &Context<'_, S>)
where
    S: Subscriber + for<'a> LookupSpan<'a>,
{
    if let Some(span) = ctx.span(id) {
        let mut visitor = JsonFieldVisitor::new();
        values.record(&mut visitor);
        let mut extensions = span.extensions_mut();
        let entry = extensions.get_mut::<JsonSpanFields>();
        if let Some(existing) = entry {
            for (k, v) in visitor.fields {
                existing.0.insert(k, v);
            }
            if let Some(msg) = visitor.message {
                existing.0.insert("message".to_string(), Value::String(msg));
            }
        } else {
            let mut fields = visitor.fields;
            if let Some(msg) = visitor.message {
                fields.insert("message".to_string(), Value::String(msg));
            }
            extensions.insert(JsonSpanFields(fields));
        }
    }
}

fn format_event_json<S>(event: &Event<'_>, ctx: &Context<'_, S>) -> Option<String>
where
    S: Subscriber + for<'a> LookupSpan<'a>,
{
    let meta = event.metadata();
    let mut visitor = JsonFieldVisitor::new();
    event.record(&mut visitor);

    let mut obj = Map::new();
    obj.insert(
        "timestamp".to_string(),
        Value::String(db::utc_now_rfc3339()),
    );
    obj.insert("level".to_string(), Value::String(meta.level().to_string()));
    obj.insert(
        "target".to_string(),
        Value::String(meta.target().to_string()),
    );
    if let Some(msg) = visitor.message {
        obj.insert("message".to_string(), Value::String(msg));
    }
    if !visitor.fields.is_empty() {
        obj.insert("fields".to_string(), Value::Object(visitor.fields));
    }

    if let Some(scope) = ctx.event_scope(event) {
        let mut spans = Vec::new();
        let mut request_id: Option<Value> = None;

        for span in scope.from_root() {
            let mut span_obj = Map::new();
            span_obj.insert("name".to_string(), Value::String(span.name().to_string()));
            if let Some(fields) = span.extensions().get::<JsonSpanFields>() {
                for (k, v) in &fields.0 {
                    if k == "request_id" {
                        request_id = Some(v.clone());
                    }
                    span_obj.insert(k.clone(), v.clone());
                }
            }
            spans.push(Value::Object(span_obj));
        }

        if let Some(current_span) = spans.last().cloned() {
            obj.insert("span".to_string(), current_span);
        }
        if !spans.is_empty() {
            obj.insert("spans".to_string(), Value::Array(spans));
        }
        if let Some(rid) = request_id {
            obj.insert("request_id".to_string(), rid);
        }
    }

    serde_json::to_string(&Value::Object(obj)).ok()
}

/// Zero-dependency single-line JSON tracing layer for `LOG_FORMAT=json` with full span context
/// (`request_id`, `method`, `path`, and nested span fields via `on_new_span` + `event_scope`).
/// Offloads I/O to the shared non-blocking stderr writer thread to avoid blocking Tokio workers.
pub struct JsonLogLayer;

impl<S> Layer<S> for JsonLogLayer
where
    S: Subscriber + for<'a> LookupSpan<'a>,
{
    fn on_new_span(&self, attrs: &span::Attributes<'_>, id: &span::Id, ctx: Context<'_, S>) {
        record_span_attributes(attrs, id, &ctx);
    }

    fn on_record(&self, id: &span::Id, values: &span::Record<'_>, ctx: Context<'_, S>) {
        record_span_values(id, values, &ctx);
    }

    fn on_event(&self, event: &Event<'_>, ctx: Context<'_, S>) {
        if let Some(mut line) = format_event_json(event, &ctx) {
            line.push('\n');
            enqueue_stderr_bytes(line.into_bytes());
        }
    }
}

/// JSON tracing layer that writes single-line JSON records into an arbitrary shared buffer
/// (primarily used for integration/regression testing of `LOG_FORMAT=json` span propagation).
#[derive(Clone)]
pub struct JsonLogBufferLayer {
    buffer: Arc<Mutex<Vec<u8>>>,
}

impl JsonLogBufferLayer {
    pub fn new(buffer: Arc<Mutex<Vec<u8>>>) -> Self {
        Self { buffer }
    }
}

impl<S> Layer<S> for JsonLogBufferLayer
where
    S: Subscriber + for<'a> LookupSpan<'a>,
{
    fn on_new_span(&self, attrs: &span::Attributes<'_>, id: &span::Id, ctx: Context<'_, S>) {
        record_span_attributes(attrs, id, &ctx);
    }

    fn on_record(&self, id: &span::Id, values: &span::Record<'_>, ctx: Context<'_, S>) {
        record_span_values(id, values, &ctx);
    }

    fn on_event(&self, event: &Event<'_>, ctx: Context<'_, S>) {
        if let Some(line) = format_event_json(event, &ctx) {
            let mut guard = self.buffer.lock().unwrap_or_else(|e| e.into_inner());
            let _ = writeln!(guard, "{line}");
        }
    }
}

/// Initialize global tracing subscriber respecting `RUST_LOG` and `LOG_FORMAT` (`text` | `json`).
/// Both `text` and `json` write to `stderr` via a single non-blocking writer thread.
pub fn init_tracing(log_format: &str) {
    let env_filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| "webdesk_backend=info,tower_http=info".into());

    if log_format.trim().eq_ignore_ascii_case("json") {
        tracing_subscriber::registry()
            .with(env_filter)
            .with(JsonLogLayer)
            .init();
    } else {
        tracing_subscriber::registry()
            .with(env_filter)
            .with(tracing_subscriber::fmt::layer().with_writer(NonBlockingStderrMakeWriter))
            .init();
    }
}

/// Generate a cryptographically secure lowercase hex secret of `num_bytes` random bytes (`2 * num_bytes` hex chars),
/// automatically zeroing both the raw entropy buffer and returned hex string on drop.
pub fn generate_random_hex_secret(num_bytes: usize) -> Zeroizing<String> {
    let mut buf = Zeroizing::new(vec![0u8; num_bytes]);
    OsRng.fill_bytes(&mut buf);
    let mut out = Zeroizing::new(String::with_capacity(num_bytes * 2));
    for &b in buf.iter() {
        use fmt::Write as _;
        let _ = write!(&mut *out, "{b:02x}");
    }
    out
}

/// CLI `--reset-password <username> [<new_password>]`:
/// resets an account's password using Argon2id, increments `token_version`, and revokes all `user_sessions`.
pub async fn run_reset_password_cli(
    database_url: &str,
    account: &str,
    new_password: Zeroizing<String>,
) -> Result<(), String> {
    let trimmed_account = account.trim();
    if trimmed_account.is_empty() {
        return Err("用户名或邮箱不能为空".to_string());
    }
    if new_password.len() > 256 || !(6..=128).contains(&new_password.chars().count()) {
        return Err("新密码长度需在 6~128 位之间（且不超过 256 字节）".to_string());
    }

    let pool = db::init_db(database_url)
        .await
        .map_err(|e| format!("打开数据库失败: {e}"))?;

    let password_hash =
        crypto::hash_password(new_password.as_str()).map_err(|e| format!("密码哈希失败: {e}"))?;
    let now = db::utc_now_rfc3339();

    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| format!("开启数据库事务失败: {e}"))?;

    let updated_user_id: Option<String> = sqlx::query_scalar(
        r#"
        UPDATE users
        SET password_hash = ?1,
            token_version = token_version + 1,
            updated_at = ?2
        WHERE username = ?3 OR email = ?3
        RETURNING id
        "#,
    )
    .bind(&password_hash)
    .bind(&now)
    .bind(trimmed_account)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("更新密码失败: {e}"))?;

    let Some(user_id) = updated_user_id else {
        let _ = tx.rollback().await;
        pool.close().await;
        return Err(format!("未找到匹配的账号: {trimmed_account}"));
    };

    sqlx::query(
        "UPDATE user_sessions SET revoked_at = ?1 WHERE user_id = ?2 AND revoked_at IS NULL",
    )
    .bind(&now)
    .bind(&user_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("吊销用户会话失败: {e}"))?;

    tx.commit()
        .await
        .map_err(|e| format!("提交密码重置事务失败: {e}"))?;

    pool.close().await;
    Ok(())
}

/// CLI `--grant-admin <username_or_email>`: promotes an existing user account to `role = 'admin'`.
pub async fn run_grant_admin_cli(database_url: &str, account: &str) -> Result<String, String> {
    let trimmed = account.trim();
    if trimmed.is_empty() {
        return Err("用户名或邮箱不能为空".to_string());
    }

    let pool = db::init_db(database_url)
        .await
        .map_err(|e| format!("打开数据库失败: {e}"))?;
    let now = db::utc_now_rfc3339();

    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| format!("开启数据库事务失败: {e}"))?;

    let updated: Option<(String, String)> = sqlx::query_as(
        r#"
        UPDATE users
        SET role = 'admin', updated_at = ?1
        WHERE username = ?2 OR email = ?2
        RETURNING id, username
        "#,
    )
    .bind(&now)
    .bind(trimmed)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("授予管理员权限失败: {e}"))?;

    let Some((_, username)) = updated else {
        let _ = tx.rollback().await;
        pool.close().await;
        return Err(format!("未找到匹配的账号: {trimmed}"));
    };

    tx.commit()
        .await
        .map_err(|e| format!("提交授权事务失败: {e}"))?;
    pool.close().await;
    Ok(username)
}

/// CLI `--revoke-admin <username_or_email>`: demotes an admin account back to `'user'`,
/// increments `token_version`, revokes all active sessions, and refuses to remove the last active admin.
pub async fn run_revoke_admin_cli(database_url: &str, account: &str) -> Result<String, String> {
    let trimmed = account.trim();
    if trimmed.is_empty() {
        return Err("用户名或邮箱不能为空".to_string());
    }

    let pool = db::init_db(database_url)
        .await
        .map_err(|e| format!("打开数据库失败: {e}"))?;
    let now = db::utc_now_rfc3339();

    let mut tx = pool
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(|e| format!("开启数据库事务失败: {e}"))?;

    let target: Option<(String, String, String, Option<String>)> = sqlx::query_as(
        r#"
        SELECT id, username, role, disabled_at
        FROM users
        WHERE username = ?1 OR email = ?1
        LIMIT 1
        "#,
    )
    .bind(trimmed)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| format!("查询目标账号失败: {e}"))?;

    let Some((user_id, username, role, disabled_at)) = target else {
        let _ = tx.rollback().await;
        pool.close().await;
        return Err(format!("未找到匹配的账号: {trimmed}"));
    };

    if role != "admin" {
        let _ = tx.rollback().await;
        pool.close().await;
        return Err(format!("账号 '{username}' 当前不是管理员"));
    }

    if disabled_at.is_none() {
        let active_admins: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM users WHERE role = 'admin' AND disabled_at IS NULL",
        )
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| format!("统计活跃管理员数量失败: {e}"))?;
        if active_admins <= 1 {
            let _ = tx.rollback().await;
            pool.close().await;
            return Err("拒绝降权：系统必须至少保留一名未禁用的管理员账号".to_string());
        }
    }

    sqlx::query(
        r#"
        UPDATE users
        SET role = 'user',
            token_version = token_version + 1,
            updated_at = ?1
        WHERE id = ?2
        "#,
    )
    .bind(&now)
    .bind(&user_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("撤销管理员权限失败: {e}"))?;

    sqlx::query(
        "UPDATE user_sessions SET revoked_at = ?1 WHERE user_id = ?2 AND revoked_at IS NULL",
    )
    .bind(&now)
    .bind(&user_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("吊销用户会话失败: {e}"))?;

    tx.commit()
        .await
        .map_err(|e| format!("提交降权事务失败: {e}"))?;
    pool.close().await;
    Ok(username)
}

/// Read password for `--reset-password` from explicit CLI arg (unless `"-"`), `WEBDESK_NEW_PASSWORD` env var, or stdin.
/// Warns on `stderr` when a plaintext password is supplied via CLI argument to encourage env/stdin usage.
pub fn resolve_cli_new_password(arg: Option<&str>) -> Result<Zeroizing<String>, String> {
    if let Some(raw) = arg {
        if raw != "-" {
            eprintln!(
                "Warning: passing a plaintext password via CLI arguments may expose it in shell history and process listings; prefer WEBDESK_NEW_PASSWORD or stdin ('-')."
            );
            return Ok(Zeroizing::new(raw.to_string()));
        }
    }
    if let Ok(env_pw) = std::env::var("WEBDESK_NEW_PASSWORD") {
        if !env_pw.is_empty() {
            return Ok(Zeroizing::new(env_pw));
        }
    }
    let mut line = String::new();
    io::stdin()
        .lock()
        .read_line(&mut line)
        .map_err(|e| format!("从标准输入读取新密码失败: {e}"))?;
    let trimmed = line.trim_end_matches(['\r', '\n']).to_string();
    if trimmed.is_empty() {
        return Err(
            "请提供新密码（建议通过 WEBDESK_NEW_PASSWORD 环境变量或标准输入 '-' 传入，也可作为第二个参数）"
                .to_string(),
        );
    }
    Ok(Zeroizing::new(trimmed))
}

/// CLI `--backup <output_db_path>`:
/// creates a consistent online SQLite snapshot via `VACUUM INTO ?1` (safe in WAL mode).
/// Verifies that the source database file already exists and opens it with `create_if_missing(false)`
/// so a wrong `DATABASE_URL` never silently creates and backs up an empty database.
/// Restricts permissions to `0600` on Unix.
pub async fn run_backup_cli(database_url: &str, output_path: &Path) -> Result<(), String> {
    if output_path.as_os_str().is_empty() {
        return Err("备份输出路径不能为空".to_string());
    }
    if output_path.exists() {
        return Err(format!(
            "目标备份文件已存在，拒绝覆盖: {}",
            output_path.display()
        ));
    }

    if let Some(src_path) = resolve_sqlite_file_path(database_url) {
        if !src_path.is_file() {
            return Err(format!(
                "源 SQLite 数据库文件不存在，拒绝创建空库备份: {}",
                src_path.display()
            ));
        }
    }

    if let Some(parent) = output_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("创建备份父目录失败（{}）: {e}", parent.display()))?;
        }
    }

    let options = SqliteConnectOptions::from_str(database_url)
        .map_err(|e| format!("解析 DATABASE_URL 失败: {e}"))?
        .create_if_missing(false)
        .busy_timeout(Duration::from_secs(5));

    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .acquire_timeout(db::SQLITE_POOL_ACQUIRE_TIMEOUT)
        .connect_with(options)
        .await
        .map_err(|e| format!("打开源数据库失败（请确认 DATABASE_URL 指向已存在的数据库）: {e}"))?;

    let output_str = output_path
        .to_str()
        .ok_or_else(|| "备份输出路径包含非法 UTF-8 字符".to_string())?;

    let res = sqlx::query("VACUUM INTO ?1")
        .bind(output_str)
        .execute(&pool)
        .await
        .map_err(|e| format!("执行 SQLite VACUUM INTO 备份失败: {e}"));

    pool.close().await;
    res?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Err(err) =
            std::fs::set_permissions(output_path, std::fs::Permissions::from_mode(0o600))
        {
            tracing::warn!(
                path = %output_path.display(),
                error = %err,
                "Failed to chmod 0600 on SQLite backup file"
            );
        }
    }

    Ok(())
}

#[derive(Debug, Clone)]
pub struct InitEnvOptions {
    pub output_path: PathBuf,
    pub force: bool,
    pub fill_missing: bool,
    pub http_local: bool,
    pub bind_loopback: bool,
    pub port: Option<u16>,
    pub origin: Option<String>,
    pub help: bool,
}

impl Default for InitEnvOptions {
    fn default() -> Self {
        Self {
            output_path: PathBuf::from(".env"),
            force: false,
            fill_missing: false,
            http_local: false,
            bind_loopback: false,
            port: None,
            origin: None,
            help: false,
        }
    }
}

#[derive(Debug, Clone)]
pub struct InitEnvOutcome {
    pub output_path: PathBuf,
    pub changed_keys: Vec<String>,
    pub notices: Vec<String>,
}

fn parse_init_env_port(raw: &str) -> Result<u16, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || !trimmed.bytes().all(|b| b.is_ascii_digit()) {
        return Err(format!(
            "Invalid --port value {raw:?}: expected an integer between 1 and 65535"
        ));
    }
    match trimmed.parse::<u16>() {
        Ok(p) if p >= 1 => Ok(p),
        _ => Err(format!(
            "Invalid --port value {raw:?}: expected an integer between 1 and 65535"
        )),
    }
}

fn normalize_init_env_origin_list(raw: &str) -> Result<String, String> {
    let parts: Vec<&str> = raw
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if parts.is_empty() {
        return Err(
            "Invalid --origin value: expected at least one http:// or https:// origin".to_string(),
        );
    }
    let mut normalized = Vec::new();
    for part in parts {
        if part == "*" || part.contains('*') {
            return Err(format!(
                "Invalid --origin value {part:?}: wildcard origins are forbidden"
            ));
        }
        let parsed =
            url::Url::parse(part).map_err(|_| format!("Invalid --origin URL: {part:?}"))?;
        if !matches!(parsed.scheme(), "http" | "https") {
            return Err(format!(
                "Invalid --origin protocol in {part:?}: only http:// and https:// are allowed"
            ));
        }
        if !parsed.username().is_empty() || parsed.password().is_some() {
            return Err(format!(
                "Invalid --origin URL {part:?}: embedded credentials are forbidden"
            ));
        }
        let origin = parsed.origin().ascii_serialization();
        if !normalized.contains(&origin) {
            normalized.push(origin);
        }
    }
    Ok(normalized.join(","))
}

/// Parse arguments passed after `--init-env`, rejecting any unknown `-*` flags cleanly.
pub fn parse_init_env_args(args: &[String]) -> Result<InitEnvOptions, String> {
    let mut opts = InitEnvOptions::default();
    let mut positional_set = false;
    let mut i = 0usize;

    while i < args.len() {
        let arg = args[i].as_str();
        match arg {
            "--help" | "-h" => {
                opts.help = true;
                return Ok(opts);
            }
            "--force" => opts.force = true,
            "--fill-missing" => opts.fill_missing = true,
            "--http-local" => opts.http_local = true,
            "--bind-loopback" => opts.bind_loopback = true,
            "--port" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    return Err("--port requires a port number (1-65535)".to_string());
                };
                opts.port = Some(parse_init_env_port(val)?);
            }
            "--origin" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    return Err(
                        "--origin requires a URL (e.g. https://desk.example.com)".to_string()
                    );
                };
                opts.origin = Some(normalize_init_env_origin_list(val)?);
            }
            "--out" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    return Err("--out requires an output file path".to_string());
                };
                if val.trim().is_empty() || val.starts_with('-') {
                    return Err(format!(
                        "--out requires a valid file path (got {val:?} instead)"
                    ));
                }
                opts.output_path = PathBuf::from(val);
                positional_set = true;
            }
            s if s.starts_with("--port=") => {
                opts.port = Some(parse_init_env_port(&s["--port=".len()..])?);
            }
            s if s.starts_with("--origin=") => {
                opts.origin = Some(normalize_init_env_origin_list(&s["--origin=".len()..])?);
            }
            s if s.starts_with("--out=") => {
                let val = &s["--out=".len()..];
                if val.trim().is_empty() || val.starts_with('-') {
                    return Err(format!(
                        "--out requires a valid file path (got {val:?} instead)"
                    ));
                }
                opts.output_path = PathBuf::from(val);
                positional_set = true;
            }
            s if s.starts_with('-') => {
                return Err(format!("Unknown --init-env option: {s}"));
            }
            pos => {
                if positional_set {
                    return Err(format!(
                        "Unexpected extra positional argument for --init-env: {pos}"
                    ));
                }
                opts.output_path = PathBuf::from(pos);
                positional_set = true;
            }
        }
        i += 1;
    }

    Ok(opts)
}

/// Parse a `.env` assignment line (`KEY=VALUE` or `export KEY=VALUE`),
/// returning `(has_export_prefix, key, raw_value_slice)`.
fn parse_env_assignment(line: &str) -> Option<(bool, &str, &str)> {
    let trimmed = line.trim_start();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return None;
    }
    let (has_export, rest) = if let Some(after_export) = trimmed.strip_prefix("export") {
        if after_export.starts_with([' ', '\t']) {
            (true, after_export.trim_start())
        } else {
            (false, trimmed)
        }
    } else {
        (false, trimmed)
    };
    let (raw_key, raw_val) = rest.split_once('=')?;
    let key = raw_key.trim();
    if key.is_empty() || key.chars().any(|c| c.is_whitespace()) {
        return None;
    }
    Some((has_export, key, raw_val))
}

/// Parse the effective value of a `.env` RHS, handling quoted strings (`""`, `''`) and trailing `#` comments.
fn parse_env_effective_value(raw_val: &str) -> String {
    let trimmed = raw_val.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Some(after_open) = trimmed.strip_prefix('"') {
        let mut out = String::new();
        let mut chars = after_open.chars();
        while let Some(ch) = chars.next() {
            if ch == '\\' {
                if let Some(escaped) = chars.next() {
                    out.push(escaped);
                }
            } else if ch == '"' {
                break;
            } else {
                out.push(ch);
            }
        }
        return out.trim().to_string();
    }
    if let Some(after_open) = trimmed.strip_prefix('\'') {
        let inner = after_open.split('\'').next().unwrap_or("");
        return inner.trim().to_string();
    }
    // Unquoted value: strip leading `#` or inline `<whitespace>#` comment
    if trimmed.starts_with('#') {
        return String::new();
    }
    let mut prev_ws = false;
    for (idx, ch) in trimmed.char_indices() {
        if ch == '#' && prev_ws {
            return trimmed[..idx].trim().to_string();
        }
        prev_ws = ch.is_whitespace();
    }
    trimmed.to_string()
}

fn set_or_append_env_key(
    lines: &mut Vec<String>,
    key: &str,
    value: &str,
    only_if_empty: bool,
) -> bool {
    let mut found = false;
    let mut updated = false;
    for line in lines.iter_mut() {
        let Some((has_export, parsed_key, raw_val)) = parse_env_assignment(line) else {
            continue;
        };
        if parsed_key == key {
            found = true;
            if only_if_empty && !parse_env_effective_value(raw_val).is_empty() {
                continue;
            }
            if has_export {
                *line = format!("export {key}={value}");
            } else {
                *line = format!("{key}={value}");
            }
            updated = true;
        }
    }
    if !found {
        lines.push(format!("{key}={value}"));
        updated = true;
    }
    updated
}

fn extract_env_value(content: &str, key: &str) -> Option<String> {
    for raw_line in content.lines() {
        if let Some((_, parsed_key, raw_val)) = parse_env_assignment(raw_line) {
            if parsed_key == key {
                return Some(parse_env_effective_value(raw_val));
            }
        }
    }
    None
}

/// Build post-initialization security notices aligned with `scripts/init-env.mjs`.
pub fn build_init_env_notices(content: &str, explicit_origin: Option<&str>) -> Vec<String> {
    let mut notices = Vec::new();
    let cookie_secure = extract_env_value(content, "COOKIE_SECURE")
        .unwrap_or_default()
        .to_ascii_lowercase();
    let cors_origins = extract_env_value(content, "CORS_ORIGINS").unwrap_or_default();
    let has_http_localhost_origin = cors_origins
        .split(',')
        .map(str::trim)
        .filter(|o| !o.is_empty())
        .any(|o| {
            url::Url::parse(o).is_ok_and(|parsed| {
                parsed.scheme() == "http"
                    && parsed
                        .host_str()
                        .is_some_and(|h| h.eq_ignore_ascii_case("localhost") || h == "127.0.0.1")
            })
        });

    if explicit_origin.is_none() && cookie_secure == "true" && has_http_localhost_origin {
        notices.push(
            format!(
                "[init-env] NOTICE: COOKIE_SECURE=true while CORS_ORIGINS is still set to plain HTTP localhost ({cors_origins}).\n  \
                 - Local / LAN plain HTTP testing: re-run with `--http-local --force` (sets COOKIE_SECURE=false so browsers send login cookies over HTTP).\n  \
                 - Production HTTPS behind reverse proxy: re-run with `--bind-loopback --origin=https://desk.example.com --force`."
            ),
        );
    }

    let allow_registration = extract_env_value(content, "ALLOW_REGISTRATION")
        .unwrap_or_default()
        .to_ascii_lowercase();
    if allow_registration != "false" {
        notices.push(
            "[init-env] TIP: For personal self-hosted instances, set ALLOW_REGISTRATION=false (or MAX_USERS=1) in .env and restart after registering your first account."
                .to_string(),
        );
    }

    notices
}

/// Render `.env` content from `source_text` applying `--init-env` options (`only_if_empty`, `--http-local`,
/// `--bind-loopback`, `--port`, `--origin`).
pub fn render_init_env_content(
    source_text: &str,
    jwt_secret: &str,
    opts: &InitEnvOptions,
    only_if_empty: bool,
) -> Result<(String, Vec<String>), String> {
    let mut lines: Vec<String> = source_text
        .lines()
        .map(|l| l.trim_end_matches('\r').to_string())
        .collect();
    let mut changed_keys = Vec::new();

    if set_or_append_env_key(&mut lines, "JWT_SECRET", jwt_secret, only_if_empty) {
        changed_keys.push("JWT_SECRET".to_string());
    }

    if opts.http_local && set_or_append_env_key(&mut lines, "COOKIE_SECURE", "false", false) {
        changed_keys.push("COOKIE_SECURE".to_string());
    }

    if opts.bind_loopback && set_or_append_env_key(&mut lines, "BIND_HOST", "127.0.0.1", false) {
        changed_keys.push("BIND_HOST".to_string());
    }

    if let Some(port) = opts.port {
        let port_str = port.to_string();
        if set_or_append_env_key(&mut lines, "PORT", &port_str, false) {
            changed_keys.push("PORT".to_string());
        }
    }

    let effective_cors = if let Some(ref origin) = opts.origin {
        Some(normalize_init_env_origin_list(origin)?)
    } else {
        opts.port
            .map(|p| format!("http://localhost:{p},http://127.0.0.1:{p}"))
    };

    if let Some(cors_val) = effective_cors {
        if set_or_append_env_key(&mut lines, "CORS_ORIGINS", &cors_val, false) {
            changed_keys.push("CORS_ORIGINS".to_string());
        }
    }

    let mut out = lines.join("\n");
    out.push('\n');
    Ok((out, changed_keys))
}

/// Render `.env` content from the single-source-of-truth root `.env.example` template,
/// injecting a freshly generated cryptographic `JWT_SECRET`.
pub fn render_init_env_template(jwt_secret: &str) -> String {
    render_init_env_content(
        ENV_EXAMPLE_TEMPLATE,
        jwt_secret,
        &InitEnvOptions::default(),
        false,
    )
    .map(|(content, _)| content)
    .unwrap_or_else(|_| format!("JWT_SECRET={jwt_secret}\n"))
}

/// Full-featured CLI `--init-env` runner matching `scripts/init-env.mjs`.
/// Writes to a same-directory `0600` temporary file, calls `sync_all`, and atomically
/// commits via `hard_link`/`rename` while rejecting symlinks to prevent truncation or symlink attacks.
pub fn run_init_env_cli_with_options(opts: &InitEnvOptions) -> Result<InitEnvOutcome, String> {
    if opts.output_path.as_os_str().is_empty() {
        return Err("输出 .env 路径不能为空".to_string());
    }

    if let Ok(meta) = std::fs::symlink_metadata(&opts.output_path) {
        if meta.file_type().is_symlink() {
            return Err(format!(
                "目标环境文件路径为符号链接，拒绝写入（{}）",
                opts.output_path.display()
            ));
        }
        if meta.is_dir() {
            return Err(format!(
                "目标环境文件路径是目录而非文件（{}）",
                opts.output_path.display()
            ));
        }
    }

    let target_exists = opts.output_path.exists();
    if target_exists && !opts.force && !opts.fill_missing {
        return Err(format!(
            "目标环境文件已存在（{}），如需补全空密钥请追加 --fill-missing，如需覆盖请追加 --force",
            opts.output_path.display()
        ));
    }

    let only_if_empty = target_exists && opts.fill_missing && !opts.force;
    let source_text = if only_if_empty {
        std::fs::read_to_string(&opts.output_path).map_err(|e| {
            format!(
                "读取现有环境文件失败（{}）: {e}",
                opts.output_path.display()
            )
        })?
    } else {
        ENV_EXAMPLE_TEMPLATE.to_string()
    };

    let parent_dir = opts
        .output_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(parent_dir)
        .map_err(|e| format!("创建目标目录失败（{}）: {e}", parent_dir.display()))?;

    let jwt_secret = generate_random_hex_secret(32);
    let (content, changed_keys) =
        render_init_env_content(&source_text, jwt_secret.as_str(), opts, only_if_empty)?;
    let notices = build_init_env_notices(&content, opts.origin.as_deref());

    let tmp_path = parent_dir.join(format!(".webdesk-env-{}.tmp", uuid::Uuid::new_v4()));
    struct TempFileCleanup(Option<PathBuf>);
    impl Drop for TempFileCleanup {
        fn drop(&mut self) {
            if let Some(p) = self.0.take() {
                let _ = std::fs::remove_file(p);
            }
        }
    }
    let mut tmp_cleanup = TempFileCleanup(Some(tmp_path.clone()));

    let mut open_opts = std::fs::OpenOptions::new();
    open_opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        open_opts.mode(0o600);
    }

    {
        let mut file = open_opts
            .open(&tmp_path)
            .map_err(|e| format!("创建临时环境文件失败（{}）: {e}", tmp_path.display()))?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = file.set_permissions(std::fs::Permissions::from_mode(0o600));
        }

        file.write_all(content.as_bytes())
            .map_err(|e| format!("写入临时环境文件内容失败（{}）: {e}", tmp_path.display()))?;
        file.sync_all()
            .map_err(|e| format!("刷新临时环境文件到磁盘失败（{}）: {e}", tmp_path.display()))?;
    }

    if !opts.force && !opts.fill_missing {
        match std::fs::hard_link(&tmp_path, &opts.output_path) {
            Ok(()) => {
                // `tmp_cleanup` removes `tmp_path` on drop while `opts.output_path` remains intact
            }
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {
                return Err(format!(
                    "目标环境文件已存在（{}），如需补全空密钥请追加 --fill-missing，如需覆盖请追加 --force",
                    opts.output_path.display()
                ));
            }
            Err(_) => {
                if opts.output_path.exists() {
                    return Err(format!(
                        "目标环境文件已存在（{}），如需补全空密钥请追加 --fill-missing，如需覆盖请追加 --force",
                        opts.output_path.display()
                    ));
                }
                std::fs::rename(&tmp_path, &opts.output_path).map_err(|e| {
                    format!(
                        "原子替换环境文件失败（{}）: {e}",
                        opts.output_path.display()
                    )
                })?;
                tmp_cleanup.0 = None;
            }
        }
    } else {
        std::fs::rename(&tmp_path, &opts.output_path).map_err(|e| {
            format!(
                "原子替换环境文件失败（{}）: {e}",
                opts.output_path.display()
            )
        })?;
        tmp_cleanup.0 = None;
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&opts.output_path, std::fs::Permissions::from_mode(0o600));
    }

    Ok(InitEnvOutcome {
        output_path: opts.output_path.clone(),
        changed_keys,
        notices,
    })
}

/// CLI `--init-env [<path>] [--force]`:
/// generates a `.env` file from root `.env.example` populated with a cryptographically strong random `JWT_SECRET`.
pub fn run_init_env_cli(output_path: &Path, force: bool) -> Result<(), String> {
    let opts = InitEnvOptions {
        output_path: output_path.to_path_buf(),
        force,
        ..InitEnvOptions::default()
    };
    run_init_env_cli_with_options(&opts).map(|_| ())
}

fn format_storage_permission_error(label: &str, path: &Path, err: &io::Error) -> String {
    format!(
        concat!(
            "存储权限自检失败：{label} 不可读写（路径：{path}；错误：{err}）。\n",
            "Storage preflight failed: {label} is not readable/writable (path: {path}; error: {err}).\n",
            "排障建议 / Troubleshooting (Distroless runtime-rootless 无内置 shell，请在宿主机执行 / run on host):\n",
            "  1. 若使用宿主机目录挂载（bind mount），请将宿主机数据目录归属权调整为容器非 root 用户（UID/GID 1000:1000）：\n",
            "     chown -R 1000:1000 ./data && chmod -R u+rwX ./data\n",
            "  2. 或改用 Docker 命名卷（named volume），并确保 SQLite 主库及 -wal/-shm/-journal 文件对当前进程可读写。\n",
            "  3. Windows / 本地运行时，请确认文件未被其他进程独占锁死且当前用户具备完全控制权限。"
        ),
        label = label,
        path = path.display(),
        err = err,
    )
}

fn check_dir_readable_writable(label: &str, dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format_storage_permission_error(label, dir, &e))?;
    let _ = std::fs::read_dir(dir).map_err(|e| format_storage_permission_error(label, dir, &e))?;
    let probe_path = dir.join(format!(".write-probe-{}", uuid::Uuid::new_v4()));
    let file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .open(&probe_path)
        .map_err(|e| format_storage_permission_error(label, dir, &e))?;
    drop(file);
    std::fs::remove_file(&probe_path)
        .map_err(|e| format_storage_permission_error(label, dir, &e))?;
    Ok(())
}

fn check_existing_file_readable_writable(label: &str, path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    if path.is_dir() {
        return Err(format_storage_permission_error(
            label,
            path,
            &io::Error::new(
                io::ErrorKind::InvalidInput,
                "expected a file, found a directory",
            ),
        ));
    }
    let file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .map_err(|e| format_storage_permission_error(label, path, &e))?;
    drop(file);
    Ok(())
}

/// Startup storage permission preflight check (Distroless non-root friendly):
/// verifies read/write access to SQLite data directory, existing SQLite DB + `-wal` / `-shm` / `-journal`
/// sidecar files, upload directory, and upload staging temp directory BEFORE initializing SQLite pools.
pub fn preflight_storage_permissions(config: &AppConfig) -> Result<(), String> {
    if let Some(db_path) = resolve_sqlite_file_path(&config.database_url) {
        let parent = db_path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        check_dir_readable_writable("SQLite 数据目录 (data dir)", parent)?;
        check_existing_file_readable_writable("SQLite 数据库文件 (database file)", &db_path)?;

        let base_os = db_path.as_os_str();
        for suffix in ["-wal", "-shm", "-journal"] {
            let mut sidecar = base_os.to_os_string();
            sidecar.push(suffix);
            let sidecar_path = PathBuf::from(sidecar);
            check_existing_file_readable_writable(
                &format!("SQLite 附属文件 ({suffix})"),
                &sidecar_path,
            )?;
        }
    }

    let upload_dir = Path::new(&config.upload_dir);
    check_dir_readable_writable("上传目录 (upload dir)", upload_dir)?;

    let temp_dir = db::upload_temp_dir(upload_dir);
    check_dir_readable_writable("上传暂存目录 (upload staging dir)", &temp_dir)?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn run_backup_cli_refuses_missing_source_database_without_creating_empty_file() {
        let dir =
            std::env::temp_dir().join(format!("webdesk-backup-missing-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let missing_src = dir.join("nonexistent.db");
        let dest = dir.join("backup.db");
        let db_url = format!("sqlite:{}?mode=rwc", missing_src.display());

        let err = run_backup_cli(&db_url, &dest)
            .await
            .expect_err("backup must fail when source DB does not exist");
        assert!(
            err.contains("不存在"),
            "expected missing source DB error, got: {err}"
        );
        assert!(
            !missing_src.exists(),
            "backup must not create an empty source DB file"
        );
        assert!(!dest.exists(), "backup must not write output on error");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn parse_init_env_args_supports_all_flags_and_rejects_unknown_flags() {
        let args: Vec<String> = vec![
            "custom.env",
            "--http-local",
            "--bind-loopback",
            "--port",
            "8080",
            "--origin",
            "https://desk.example.com:443",
            "--fill-missing",
            "--force",
        ]
        .into_iter()
        .map(String::from)
        .collect();
        let opts = parse_init_env_args(&args).expect("valid init-env args");
        assert_eq!(opts.output_path, PathBuf::from("custom.env"));
        assert!(opts.http_local);
        assert!(opts.bind_loopback);
        assert_eq!(opts.port, Some(8080));
        assert_eq!(opts.origin.as_deref(), Some("https://desk.example.com"));
        assert!(opts.fill_missing);
        assert!(opts.force);

        let bad_args = vec!["--unknown-flag".to_string()];
        assert!(parse_init_env_args(&bad_args).is_err());
    }
}
