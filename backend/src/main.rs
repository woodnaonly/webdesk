use std::{net::SocketAddr, path::Path, time::Duration};

use webdesk_backend::{build_router, config::AppConfig, init_app_state, ops};

const LOG_FLUSH_TIMEOUT: Duration = Duration::from_secs(2);

fn print_cli_help() {
    eprintln!(
        concat!(
            "webdesk-backend {}\n\n",
            "USAGE:\n",
            "  webdesk-backend                                          Start HTTP server\n",
            "  webdesk-backend --healthcheck                            Probe /api/v1/health (exit 0 only on HTTP 200)\n",
            "  webdesk-backend --reset-password <user> [<new_password>] Reset user password & revoke active tokens\n",
            "  webdesk-backend --grant-admin <user>                     Promote an existing user to admin role\n",
            "  webdesk-backend --revoke-admin <user>                    Revoke admin role (protects last active admin)\n",
            "  webdesk-backend --backup <output_db_path>                Online SQLite backup via VACUUM INTO\n",
            "  webdesk-backend --init-env [<output_path>] [options]     Generate .env with strong random secrets\n",
            "      Options: --http-local --bind-loopback --port <port> --origin <url> --fill-missing --force\n",
            "  webdesk-backend --version, -V                            Show version information\n",
            "  webdesk-backend --help, -h                               Show this help message\n"
        ),
        env!("CARGO_PKG_VERSION")
    );
}

fn resolve_database_url_from_env() -> String {
    std::env::var("DATABASE_URL")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "sqlite:data/webdesk.db?mode=rwc".to_string())
}

fn build_current_thread_runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap_or_else(|err| {
            eprintln!("Error: failed to initialize lightweight runtime: {err}");
            std::process::exit(1);
        })
}

fn main() {
    if !Path::new(".env").exists() && Path::new("backend/.env").is_file() {
        let _ = dotenvy::from_path("backend/.env");
    } else {
        let _ = dotenvy::dotenv();
    }

    let args: Vec<String> = std::env::args().skip(1).collect();

    // Handle all CLI subcommands BEFORE creating a multi-threaded Tokio runtime so
    // lightweight invocations (`--healthcheck`, `--version`, `--help`, `--init-env`, etc.)
    // never spawn N CPU-core worker threads or hit tight container `pids_limit` budgets.
    if let Some(first) = args.first().map(String::as_str) {
        match first {
            "--help" | "-h" => {
                print_cli_help();
                return;
            }
            "--version" | "-V" => {
                println!("webdesk-backend {}", env!("CARGO_PKG_VERSION"));
                return;
            }
            "--healthcheck" => {
                let port = std::env::var("PORT")
                    .ok()
                    .and_then(|raw| raw.trim().parse::<u16>().ok())
                    .filter(|&p| p > 0)
                    .unwrap_or(3000);
                let ok = webdesk_backend::run_healthcheck_probe_sync(port);
                std::process::exit(if ok { 0 } else { 1 });
            }
            "--init-env" => {
                let opts = match ops::parse_init_env_args(&args[1..]) {
                    Ok(o) => o,
                    Err(err) => {
                        eprintln!("Error: {err}");
                        std::process::exit(1);
                    }
                };
                if opts.help {
                    print_cli_help();
                    return;
                }
                match ops::run_init_env_cli_with_options(&opts) {
                    Ok(outcome) => {
                        println!(
                            "Generated environment file at {} (updated keys: {})",
                            outcome.output_path.display(),
                            if outcome.changed_keys.is_empty() {
                                "none".to_string()
                            } else {
                                outcome.changed_keys.join(", ")
                            }
                        );
                        for notice in outcome.notices {
                            println!("{notice}");
                        }
                        return;
                    }
                    Err(err) => {
                        eprintln!("Error: {err}");
                        std::process::exit(1);
                    }
                }
            }
            "--reset-password" => {
                let Some(account) = args.get(1) else {
                    eprintln!(
                        "Error: --reset-password requires <username> (and optional <new_password> or WEBDESK_NEW_PASSWORD/stdin)"
                    );
                    std::process::exit(1);
                };
                let new_password =
                    match ops::resolve_cli_new_password(args.get(2).map(String::as_str)) {
                        Ok(pw) => pw,
                        Err(err) => {
                            eprintln!("Error: {err}");
                            std::process::exit(1);
                        }
                    };
                let db_url = resolve_database_url_from_env();
                let rt = build_current_thread_runtime();
                match rt.block_on(ops::run_reset_password_cli(&db_url, account, new_password)) {
                    Ok(()) => {
                        println!(
                            "Password reset succeeded for account '{account}'; all previous tokens and sessions revoked."
                        );
                        return;
                    }
                    Err(err) => {
                        eprintln!("Error: {err}");
                        std::process::exit(1);
                    }
                }
            }
            "--grant-admin" => {
                let Some(account) = args.get(1) else {
                    eprintln!("Error: --grant-admin requires <username_or_email>");
                    std::process::exit(1);
                };
                let db_url = resolve_database_url_from_env();
                let rt = build_current_thread_runtime();
                match rt.block_on(ops::run_grant_admin_cli(&db_url, account)) {
                    Ok(username) => {
                        println!("Granted admin role to account '{username}'.");
                        return;
                    }
                    Err(err) => {
                        eprintln!("Error: {err}");
                        std::process::exit(1);
                    }
                }
            }
            "--revoke-admin" => {
                let Some(account) = args.get(1) else {
                    eprintln!("Error: --revoke-admin requires <username_or_email>");
                    std::process::exit(1);
                };
                let db_url = resolve_database_url_from_env();
                let rt = build_current_thread_runtime();
                match rt.block_on(ops::run_revoke_admin_cli(&db_url, account)) {
                    Ok(username) => {
                        println!(
                            "Revoked admin role for account '{username}'; active sessions invalidated."
                        );
                        return;
                    }
                    Err(err) => {
                        eprintln!("Error: {err}");
                        std::process::exit(1);
                    }
                }
            }
            "--backup" => {
                let Some(out_arg) = args.get(1) else {
                    eprintln!("Error: --backup requires <output_db_path>");
                    std::process::exit(1);
                };
                let db_url = resolve_database_url_from_env();
                let rt = build_current_thread_runtime();
                match rt.block_on(ops::run_backup_cli(&db_url, Path::new(out_arg))) {
                    Ok(()) => {
                        println!("SQLite backup written cleanly to {out_arg}");
                        return;
                    }
                    Err(err) => {
                        eprintln!("Error: {err}");
                        std::process::exit(1);
                    }
                }
            }
            other => {
                eprintln!("Unknown CLI argument or option: {other}");
                print_cli_help();
                std::process::exit(1);
            }
        }
    }

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap_or_else(|err| {
            eprintln!("Error: failed to initialize Tokio runtime: {err}");
            std::process::exit(1);
        });
    let exit_code = rt.block_on(run_server());
    drop(rt);
    // Flush async log dispatcher on main thread outside Tokio worker pool
    let _ = ops::flush_logs(LOG_FLUSH_TIMEOUT);
    if exit_code != 0 {
        std::process::exit(exit_code);
    }
}

async fn run_server() -> i32 {
    let raw_log_format = std::env::var("LOG_FORMAT").unwrap_or_else(|_| "text".to_string());
    ops::init_tracing(&raw_log_format);

    let config = match AppConfig::try_from_env() {
        Ok(cfg) => cfg,
        Err(err) => {
            tracing::error!("{err}");
            return 1;
        }
    };

    if let Err(err) = ops::preflight_storage_permissions(&config) {
        tracing::error!("{err}");
        return 1;
    }

    let bind_ip: std::net::IpAddr = match config.host.trim().trim_matches(['[', ']']).parse() {
        Ok(ip) => ip,
        Err(err) => {
            tracing::error!(host = %config.host, port = config.port, error = %err, "Invalid HOST IP address");
            return 1;
        }
    };
    let bind_addr = SocketAddr::new(bind_ip, config.port);

    let state = match init_app_state(config).await {
        Ok(s) => s,
        Err(err) => {
            tracing::error!(error = %err, "Failed to initialize application state");
            return 1;
        }
    };

    let app = build_router(state.clone());

    let listener = match tokio::net::TcpListener::bind(bind_addr).await {
        Ok(l) => l,
        Err(err) => {
            tracing::error!(addr = %bind_addr, error = %err, "Failed to bind TCP listener");
            state.shutdown().await;
            return 1;
        }
    };

    tracing::info!("WebDesk backend listening on http://{}", bind_addr);

    if let Err(err) = axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await
    {
        tracing::error!(error = %err, "HTTP server terminated with error");
        state.shutdown().await;
        return 1;
    }

    tracing::info!("Stopping background maintenance tasks and closing SQLite pools...");
    state.shutdown().await;
    tracing::info!("WebDesk backend shut down cleanly.");
    0
}

async fn shutdown_signal() {
    let ctrl_c = async {
        if let Err(err) = tokio::signal::ctrl_c().await {
            tracing::error!(error = %err, "Failed to install Ctrl+C signal handler");
            std::future::pending::<()>().await;
        }
    };

    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut sig) => {
                sig.recv().await;
            }
            Err(err) => {
                tracing::error!(error = %err, "Failed to install SIGTERM signal handler");
                std::future::pending::<()>().await;
            }
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {
            tracing::info!("Received Ctrl+C signal, initiating graceful shutdown...");
        }
        _ = terminate => {
            tracing::info!("Received SIGTERM signal, initiating graceful shutdown...");
        }
    }
}
