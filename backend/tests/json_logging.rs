use std::sync::{Arc, Mutex};

use axum::http::StatusCode;
use serde_json::Value;
use tracing_subscriber::layer::SubscriberExt;
use webdesk_backend::ops;

mod common;
use common::TestServer;

#[test]
fn p0_json_log_layer_propagates_request_id_method_and_path_from_http_span() {
    let buffer = Arc::new(Mutex::new(Vec::<u8>::new()));
    let subscriber =
        tracing_subscriber::registry().with(ops::JsonLogBufferLayer::new(Arc::clone(&buffer)));

    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("build current-thread runtime");

    tracing::subscriber::with_default(subscriber, || {
        tracing::callsite::rebuild_interest_cache();
        rt.block_on(async {
            let srv = TestServer::spawn_default().await;
            let client = reqwest::Client::new();

            // Trigger an auth-related INFO event inside the HTTP `http_request` TraceLayer span
            let res = client
                .post(format!("{}/api/v1/auth/logout", srv.base_url))
                .header("x-request-id", "req-json-trace-42")
                .send()
                .await
                .expect("send logout request");
            assert_eq!(res.status(), StatusCode::OK);

            // Also verify dynamic `span.record(...)` updates propagate into JSON log lines
            let dynamic_span = tracing::info_span!(
                "custom_op",
                request_id = "req-dynamic-99",
                dynamic_field = tracing::field::Empty
            );
            dynamic_span.record("dynamic_field", "recorded-value");
            {
                let _enter = dynamic_span.enter();
                tracing::info!(event = "custom.op.done", "Dynamic span record test");
            }

            srv.shutdown().await;
        });
    });

    let raw = String::from_utf8(buffer.lock().unwrap().clone()).expect("valid utf8 json logs");
    let mut matched_http = false;
    let mut matched_dynamic = false;
    for line in raw.lines().filter(|l| !l.trim().is_empty()) {
        let val: Value =
            serde_json::from_str(line).expect("each LOG_FORMAT=json line is valid JSON");
        if val.get("request_id").and_then(|v| v.as_str()) == Some("req-json-trace-42")
            && val["span"]["name"].as_str() == Some("http_request")
            && val["span"]["method"].as_str() == Some("POST")
            && val["span"]["path"].as_str() == Some("/api/v1/auth/logout")
            && val["spans"].as_array().is_some_and(|a| !a.is_empty())
        {
            matched_http = true;
        }
        if val.get("request_id").and_then(|v| v.as_str()) == Some("req-dynamic-99")
            && val["span"]["dynamic_field"].as_str() == Some("recorded-value")
        {
            matched_dynamic = true;
        }
    }
    assert!(
        matched_http,
        "expected LOG_FORMAT=json output to include request_id, method, and path from TraceLayer span; got:\n{raw}"
    );
    assert!(
        matched_dynamic,
        "expected LOG_FORMAT=json output to include dynamically recorded span fields; got:\n{raw}"
    );
}
