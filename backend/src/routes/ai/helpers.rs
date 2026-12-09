use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::Url;

use crate::{
    error::{AppError, AppResult},
    net_guard::{
        is_loopback_url_target, normalize_host_for_policy, validate_ai_local_http_url,
        validate_public_http_url,
    },
};

pub(crate) const MAX_AI_CHAT_MESSAGES: usize = 100;
pub(crate) const MAX_AI_MESSAGE_CONTENT_CHARS: usize = 128_000;
pub(crate) const MAX_AI_MESSAGE_NAME_CHARS: usize = 128;
pub(crate) const MAX_AI_MESSAGE_NAME_BYTES: usize = 256;
pub(crate) const MAX_AI_API_KEY_BYTES: usize = 1024;
const MAX_AI_NESTED_JSON_DEPTH: usize = 8;
const MAX_AI_CONTENT_ARRAY_BYTES: usize = 512 * 1024;
const MAX_AI_TOOL_CALLS_ITEMS: usize = 64;
const MAX_AI_TOOL_CALLS_BYTES: usize = 256 * 1024;

fn validate_json_depth_and_size(
    root: &Value,
    max_depth: usize,
    max_bytes: usize,
    field_label: &str,
) -> AppResult<()> {
    let mut stack = vec![(root, 1usize)];
    let mut total_bytes = 0usize;

    while let Some((node, depth)) = stack.pop() {
        if depth > max_depth {
            return Err(AppError::BadRequest(format!(
                "{field_label} 嵌套层级不能超过 {max_depth} 层"
            )));
        }
        let delta = match node {
            Value::Null => 4,
            Value::Bool(b) => {
                if *b {
                    4
                } else {
                    5
                }
            }
            Value::Number(_) => 16,
            Value::String(s) => s.len().saturating_add(2),
            Value::Array(items) => {
                for item in items {
                    stack.push((item, depth + 1));
                }
                items.len().saturating_add(2)
            }
            Value::Object(map) => {
                let mut overhead = 2usize;
                for (k, v) in map {
                    overhead = overhead.saturating_add(k.len().saturating_add(4));
                    stack.push((v, depth + 1));
                }
                overhead
            }
        };
        total_bytes = total_bytes.saturating_add(delta);
        if total_bytes > max_bytes {
            return Err(AppError::BadRequest(format!(
                "{field_label} 内容体积超出允许上限"
            )));
        }
    }

    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct AiMessage {
    pub(crate) role: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) content: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) name: Option<String>,
    #[serde(
        default,
        rename = "tool_calls",
        alias = "toolCalls",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) tool_calls: Option<Value>,
    #[serde(
        default,
        rename = "tool_call_id",
        alias = "toolCallId",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) tool_call_id: Option<String>,
}

fn normalized_url_origin(url: &Url) -> (String, String, Option<u16>) {
    (
        url.scheme().to_ascii_lowercase(),
        url.host_str()
            .unwrap_or_default()
            .trim_matches(['[', ']'])
            .trim_end_matches('.')
            .to_ascii_lowercase(),
        url.port_or_known_default(),
    )
}

pub(crate) fn same_url_origin(a: &str, b: &str) -> bool {
    match (Url::parse(a), Url::parse(b)) {
        (Ok(ua), Ok(ub)) => normalized_url_origin(&ua) == normalized_url_origin(&ub),
        _ => false,
    }
}

pub(crate) async fn read_response_bytes_capped(
    mut resp: reqwest::Response,
    max_bytes: usize,
    truncate_on_overflow: bool,
) -> AppResult<Vec<u8>> {
    if !truncate_on_overflow {
        if let Some(len) = resp.content_length() {
            if len > max_bytes as u64 {
                return Err(AppError::BadGateway(format!(
                    "AI upstream Content-Length {len} exceeds {max_bytes} limit"
                )));
            }
        }
    }

    let mut buf = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| AppError::BadGateway(format!("AI upstream read chunk error: {e}")))?
    {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            if truncate_on_overflow {
                let remaining = max_bytes.saturating_sub(buf.len());
                buf.extend_from_slice(&chunk[..remaining]);
                break;
            }
            return Err(AppError::BadGateway(format!(
                "AI upstream response exceeded {max_bytes} byte limit"
            )));
        }
        buf.extend_from_slice(&chunk);
    }

    Ok(buf)
}

pub(crate) fn validate_ai_chat_messages(messages: &[AiMessage]) -> AppResult<()> {
    if messages.is_empty() {
        return Err(AppError::BadRequest("messages 不能为空".to_string()));
    }
    if messages.len() > MAX_AI_CHAT_MESSAGES {
        return Err(AppError::BadRequest(format!(
            "单次对话消息条数不能超过 {MAX_AI_CHAT_MESSAGES} 条"
        )));
    }
    for msg in messages {
        if !matches!(
            msg.role.as_str(),
            "system" | "developer" | "user" | "assistant" | "tool"
        ) {
            return Err(AppError::BadRequest(
                "消息 role 仅支持 system、developer、user、assistant 或 tool".to_string(),
            ));
        }

        if let Some(ref content) = msg.content {
            match content {
                Value::Null => {}
                Value::String(s) => {
                    if s.len() > MAX_AI_MESSAGE_CONTENT_CHARS * 4
                        || s.chars().count() > MAX_AI_MESSAGE_CONTENT_CHARS
                    {
                        return Err(AppError::BadRequest(format!(
                            "单条消息内容长度不能超过 {MAX_AI_MESSAGE_CONTENT_CHARS} 个字符"
                        )));
                    }
                }
                Value::Array(parts) => {
                    if parts.len() > 64 {
                        return Err(AppError::BadRequest(
                            "单条多模态消息分片数量不能超过 64 个".to_string(),
                        ));
                    }
                    validate_json_depth_and_size(
                        content,
                        MAX_AI_NESTED_JSON_DEPTH,
                        MAX_AI_CONTENT_ARRAY_BYTES,
                        "消息 content 数组",
                    )?;
                    let mut total_chars = 0usize;
                    for part in parts {
                        if let Some(text) = part.get("text").and_then(|v| v.as_str()) {
                            total_chars = total_chars.saturating_add(text.chars().count());
                            if total_chars > MAX_AI_MESSAGE_CONTENT_CHARS {
                                return Err(AppError::BadRequest(format!(
                                    "单条消息内容长度不能超过 {MAX_AI_MESSAGE_CONTENT_CHARS} 个字符"
                                )));
                            }
                        }
                    }
                }
                _ => {
                    return Err(AppError::BadRequest(
                        "消息 content 仅支持字符串、多模态内容数组或 null".to_string(),
                    ));
                }
            }
        } else if msg.tool_calls.is_none() {
            return Err(AppError::BadRequest(
                "消息缺少 content 或 tool_calls 字段".to_string(),
            ));
        }

        if let Some(ref tool_calls) = msg.tool_calls {
            let Some(arr) = tool_calls.as_array() else {
                return Err(AppError::BadRequest(
                    "消息 tool_calls 字段必须为数组".to_string(),
                ));
            };
            if arr.len() > MAX_AI_TOOL_CALLS_ITEMS {
                return Err(AppError::BadRequest(format!(
                    "单条消息 tool_calls 数量不能超过 {MAX_AI_TOOL_CALLS_ITEMS} 个"
                )));
            }
            validate_json_depth_and_size(
                tool_calls,
                MAX_AI_NESTED_JSON_DEPTH,
                MAX_AI_TOOL_CALLS_BYTES,
                "消息 tool_calls",
            )?;
        }
        if let Some(ref name) = msg.name {
            if name.len() > MAX_AI_MESSAGE_NAME_BYTES
                || name.chars().count() > MAX_AI_MESSAGE_NAME_CHARS
            {
                return Err(AppError::BadRequest(format!(
                    "消息 name 长度不能超过 {MAX_AI_MESSAGE_NAME_CHARS} 个字符"
                )));
            }
            if name.chars().any(|c| c.is_control()) {
                return Err(AppError::BadRequest(
                    "消息 name 不能包含非法控制字符".to_string(),
                ));
            }
        }
        if let Some(ref tool_call_id) = msg.tool_call_id {
            if tool_call_id.len() > 256 {
                return Err(AppError::BadRequest(
                    "消息 tool_call_id 长度不能超过 256 字符".to_string(),
                ));
            }
        }
    }
    Ok(())
}

pub(crate) fn is_allowed_local_host(url: &Url, allowed_local_hosts: &[String]) -> bool {
    if is_loopback_url_target(url) {
        return true;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let host_lower = normalize_host_for_policy(host);
    allowed_local_hosts
        .iter()
        .any(|allowed| normalize_host_for_policy(allowed) == host_lower)
}

pub(crate) fn validate_ai_base_url(
    raw: &str,
    allow_local: bool,
    allowed_local_ports: &[u16],
    allowed_local_hosts: &[String],
) -> AppResult<Url> {
    let parsed =
        Url::parse(raw).map_err(|_| AppError::BadRequest("无效的 AI Base URL".to_string()))?;

    match parsed.scheme() {
        "http" | "https" => {}
        _ => {
            return Err(AppError::BadRequest(
                "AI Base URL 仅支持 http:// 或 https://".to_string(),
            ))
        }
    }

    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err(AppError::BadRequest(
            "AI Base URL 不能包含查询参数（?）或锚点（#）".to_string(),
        ));
    }

    if is_allowed_local_host(&parsed, allowed_local_hosts) {
        if !allow_local {
            return Err(AppError::BadRequest(
                "当前服务器禁止访问本机 AI 接口".to_string(),
            ));
        }
        let port = parsed.port_or_known_default().unwrap_or(0);
        if !allowed_local_ports.contains(&port) {
            return Err(AppError::BadRequest(format!(
                "本机 AI 端口 {port} 不在允许的白名单（AI_ALLOWED_LOCAL_PORTS）范围内"
            )));
        }
        validate_ai_local_http_url(&parsed, allowed_local_hosts)?;
        return Ok(parsed);
    }

    // Non-local (public internet) AI Base URL MUST enforce HTTPS to protect API keys & conversations in transit.
    if parsed.scheme() != "https" {
        return Err(AppError::BadRequest(
            "公网 AI Base URL 必须使用 https:// 协议".to_string(),
        ));
    }

    validate_public_http_url(&parsed)?;
    Ok(parsed)
}

pub fn normalize_chat_completions_url(base: &Url) -> AppResult<String> {
    if base.query().is_some() || base.fragment().is_some() {
        return Err(AppError::BadRequest(
            "AI Base URL 不能包含查询参数（?）或锚点（#）".to_string(),
        ));
    }

    let mut normalized = base.clone();
    let clean_path = normalized.path().trim_end_matches('/');
    let target_path = if clean_path.ends_with("/chat/completions") {
        clean_path.to_string()
    } else if clean_path.is_empty() {
        "/v1/chat/completions".to_string()
    } else {
        format!("{clean_path}/chat/completions")
    };
    normalized.set_path(&target_path);
    Ok(normalized.to_string())
}

fn bearer_secret_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\bBearer\s+[A-Za-z0-9._~+/=-]+").expect("valid bearer redact regex")
    })
}

fn sk_secret_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"sk-[A-Za-z0-9._-]{4,}").expect("valid sk- redact regex"))
}

/// Redact `Bearer <token>` and `sk-...` API keys from upstream error strings before logging.
pub fn redact_ai_secrets(input: &str) -> String {
    let step1 = bearer_secret_regex().replace_all(input, "Bearer [REDACTED]");
    let step2 = sk_secret_regex().replace_all(&step1, "sk-[REDACTED]");
    step2.into_owned()
}

/// Redact the exact active request `api_key` (when `len >= 6`, covering non-`sk-` provider keys
/// such as `AIza...`, `gsk_...`, or custom tokens) first, then apply generic pattern redaction.
pub fn redact_ai_secrets_with_key(input: &str, api_key: &str) -> String {
    let trimmed = api_key.trim();
    if trimmed.len() >= 6 && input.contains(trimmed) {
        let masked = input.replace(trimmed, "[REDACTED]");
        redact_ai_secrets(&masked)
    } else {
        redact_ai_secrets(input)
    }
}

pub(crate) fn extract_upstream_error_message(raw: &str, api_key: &str) -> String {
    let extracted = if let Ok(val) = serde_json::from_str::<Value>(raw) {
        if let Some(msg) = val
            .get("error")
            .and_then(|e| e.get("message"))
            .and_then(|m| m.as_str())
        {
            msg.to_string()
        } else if let Some(msg) = val.get("message").and_then(|m| m.as_str()) {
            msg.to_string()
        } else {
            raw.trim().to_string()
        }
    } else {
        raw.trim().to_string()
    };

    if extracted.is_empty() {
        "上游服务未返回详细错误信息".to_string()
    } else {
        redact_ai_secrets_with_key(&extracted, api_key)
            .chars()
            .take(300)
            .collect()
    }
}
