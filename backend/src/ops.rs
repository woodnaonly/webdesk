use std::{
    fmt,
    io::{self, BufRead, Write},
    path::Path,
    sync::{Arc, Mutex},
};

use rand::{rngs::OsRng, RngCore};
use serde_json::{Map, Value};
use tracing::{
    field::{Field, Visit},
    span, Event, Subscriber,
};
use tracing_subscriber::{
    layer::{Context, SubscriberExt},
    registry::LookupSpan,
    util::SubscriberInitExt,
    Layer,
};
use zeroize::Zeroizing;

use crate::{crypto, db};

const ENV_EXAMPLE_TEMPLATE: &str = include_str!("../../.env.example");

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
        if let Some(line) = format_event_json(event, &ctx) {
            let mut stderr = io::stderr().lock();
            let _ = writeln!(stderr, "{line}");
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
            .with(tracing_subscriber::fmt::layer())
            .init();
    }
}

/// Generate a cryptographically secure lowercase hex secret of `num_bytes` random bytes (`2 * num_bytes` hex chars).
pub fn generate_random_hex_secret(num_bytes: usize) -> String {
    let mut buf = vec![0u8; num_bytes];
    OsRng.fill_bytes(&mut buf);
    let mut out = String::with_capacity(num_bytes * 2);
    for b in buf {
        use fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

/// CLI `--reset-password <username> [<new_password>]`:
/// resets an account's password using Argon2id and increments `token_version` to revoke all existing sessions.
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

    let res = sqlx::query(
        r#"
        UPDATE users
        SET password_hash = ?1,
            token_version = token_version + 1,
            updated_at = ?2
        WHERE username = ?3 OR email = ?3
        "#,
    )
    .bind(&password_hash)
    .bind(&now)
    .bind(trimmed_account)
    .execute(&pool)
    .await
    .map_err(|e| format!("更新密码失败: {e}"))?;

    pool.close().await;

    if res.rows_affected() == 0 {
        return Err(format!("未找到匹配的账号: {trimmed_account}"));
    }

    Ok(())
}

/// Read password for `--reset-password` from explicit CLI arg (unless `"-"`), `WEBDESK_NEW_PASSWORD` env var, or stdin.
pub fn resolve_cli_new_password(arg: Option<&str>) -> Result<Zeroizing<String>, String> {
    if let Some(raw) = arg {
        if raw != "-" {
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
            "请提供新密码（作为第二个参数、通过 WEBDESK_NEW_PASSWORD 环境变量或通过标准输入传入）"
                .to_string(),
        );
    }
    Ok(Zeroizing::new(trimmed))
}

/// CLI `--backup <output_db_path>`:
/// creates a consistent online SQLite snapshot via `VACUUM INTO ?1` (safe in WAL mode).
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
    if let Some(parent) = output_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("创建备份父目录失败（{}）: {e}", parent.display()))?;
        }
    }

    let pool = db::init_db(database_url)
        .await
        .map_err(|e| format!("打开数据库失败: {e}"))?;

    let output_str = output_path
        .to_str()
        .ok_or_else(|| "备份输出路径包含非法 UTF-8 字符".to_string())?;

    sqlx::query("VACUUM INTO ?1")
        .bind(output_str)
        .execute(&pool)
        .await
        .map_err(|e| format!("执行 SQLite VACUUM INTO 备份失败: {e}"))?;

    pool.close().await;
    Ok(())
}

/// Render `.env` content from the single-source-of-truth root `.env.example` template,
/// injecting freshly generated cryptographic `JWT_SECRET` and `AI_ENCRYPTION_KEY`.
pub fn render_init_env_template(jwt_secret: &str, ai_encryption_key: &str) -> String {
    let mut injected_jwt = false;
    let mut injected_ai = false;
    let mut lines = Vec::new();

    for raw_line in ENV_EXAMPLE_TEMPLATE.lines() {
        let line = raw_line.trim_end_matches('\r');
        if !injected_jwt && line.starts_with("JWT_SECRET=") {
            lines.push(format!("JWT_SECRET={jwt_secret}"));
            injected_jwt = true;
        } else if !injected_ai && line.starts_with("AI_ENCRYPTION_KEY=") {
            lines.push(format!("AI_ENCRYPTION_KEY={ai_encryption_key}"));
            injected_ai = true;
        } else {
            lines.push(line.to_string());
        }
    }

    if !injected_jwt {
        lines.push(format!("JWT_SECRET={jwt_secret}"));
    }
    if !injected_ai {
        lines.push(format!("AI_ENCRYPTION_KEY={ai_encryption_key}"));
    }

    let mut out = lines.join("\n");
    out.push('\n');
    out
}

/// CLI `--init-env [<path>] [--force]`:
/// generates a `.env` file from root `.env.example` populated with cryptographically strong distinct random secrets.
pub fn run_init_env_cli(output_path: &Path, force: bool) -> Result<(), String> {
    if output_path.as_os_str().is_empty() {
        return Err("输出 .env 路径不能为空".to_string());
    }
    if output_path.exists() && !force {
        return Err(format!(
            "目标环境文件已存在（{}），如需覆盖请追加 --force",
            output_path.display()
        ));
    }
    if let Some(parent) = output_path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("创建目标目录失败（{}）: {e}", parent.display()))?;
        }
    }

    let jwt_secret = generate_random_hex_secret(32);
    let ai_encryption_key = generate_random_hex_secret(32);
    let content = render_init_env_template(&jwt_secret, &ai_encryption_key);

    let mut file = if force {
        std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(output_path)
    } else {
        std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(output_path)
    }
    .map_err(|e| format!("写入环境文件失败（{}）: {e}", output_path.display()))?;

    file.write_all(content.as_bytes())
        .map_err(|e| format!("写入环境文件内容失败（{}）: {e}", output_path.display()))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(output_path, std::fs::Permissions::from_mode(0o600));
    }

    Ok(())
}
