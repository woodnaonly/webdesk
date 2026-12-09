use std::{
    collections::HashMap,
    sync::Mutex as StdMutex,
    time::{Duration, Instant},
};

pub const UPSTREAM_BREAKER_FAILURE_THRESHOLD: u32 = 2;
pub const UPSTREAM_BREAKER_COOLDOWN: Duration = Duration::from_secs(30);
pub const MAX_UPSTREAM_BREAKER_ENTRIES: usize = 256;
const HALF_OPEN_PROBE_TIMEOUT: Duration = Duration::from_secs(15);

/// Lightweight per-upstream circuit breaker with half-open single-probe protection
/// (`half_open_in_flight`) and bounded map capacity to avoid thundering-herd retries
/// or unbounded memory growth when external third-party APIs are unreachable.
#[derive(Debug)]
pub struct UpstreamCircuitBreaker {
    states: StdMutex<HashMap<String, UpstreamCircuitState>>,
    max_entries: usize,
}

impl Default for UpstreamCircuitBreaker {
    fn default() -> Self {
        Self::with_capacity(MAX_UPSTREAM_BREAKER_ENTRIES)
    }
}

#[derive(Debug, Clone, Copy)]
struct UpstreamCircuitState {
    consecutive_failures: u32,
    open_until: Option<Instant>,
    half_open_in_flight: bool,
    half_open_started_at: Option<Instant>,
    last_updated: Instant,
}

impl UpstreamCircuitBreaker {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_capacity(max_entries: usize) -> Self {
        Self {
            states: StdMutex::new(HashMap::new()),
            max_entries: max_entries.max(1),
        }
    }

    /// Check whether `service` is currently open (blocked).
    /// When the cooldown expires, admits exactly ONE half-open probe (`half_open_in_flight = true`)
    /// and blocks concurrent callers until `record_success`, `record_failure`, or probe timeout.
    pub fn is_open(&self, service: &str) -> bool {
        let now = Instant::now();
        let mut guard = self.states.lock().unwrap_or_else(|e| e.into_inner());
        let Some(state) = guard.get_mut(service) else {
            return false;
        };

        if let Some(until) = state.open_until {
            if until > now {
                return true;
            }
            // Cooldown elapsed: transition to half-open and admit a single probe.
            state.open_until = None;
            state.half_open_in_flight = true;
            state.half_open_started_at = Some(now);
            state.last_updated = now;
            return false;
        }

        if state.half_open_in_flight {
            if let Some(started) = state.half_open_started_at {
                if now.saturating_duration_since(started) >= HALF_OPEN_PROBE_TIMEOUT {
                    // Previous probe never reported back (e.g. cancelled); admit a fresh probe.
                    state.half_open_started_at = Some(now);
                    state.last_updated = now;
                    return false;
                }
            }
            return true;
        }

        false
    }

    pub fn record_success(&self, service: &str) {
        let mut guard = self.states.lock().unwrap_or_else(|e| e.into_inner());
        guard.remove(service);
    }

    pub fn record_failure(&self, service: &str, threshold: u32, cooldown: Duration) {
        let now = Instant::now();
        let mut guard = self.states.lock().unwrap_or_else(|e| e.into_inner());

        if !guard.contains_key(service) && guard.len() >= self.max_entries {
            // Evict expired/idle entries first, then oldest `last_updated` entry.
            guard.retain(|_, st| {
                st.open_until.is_some_and(|u| u > now)
                    || (st.half_open_in_flight
                        && st.half_open_started_at.is_some_and(|s| {
                            now.saturating_duration_since(s) < HALF_OPEN_PROBE_TIMEOUT
                        }))
            });
            while guard.len() >= self.max_entries {
                let oldest_key = guard
                    .iter()
                    .min_by_key(|(_, st)| st.last_updated)
                    .map(|(k, _)| k.clone());
                if let Some(key) = oldest_key {
                    guard.remove(&key);
                } else {
                    break;
                }
            }
        }

        let entry = guard
            .entry(service.to_string())
            .or_insert(UpstreamCircuitState {
                consecutive_failures: 0,
                open_until: None,
                half_open_in_flight: false,
                half_open_started_at: None,
                last_updated: now,
            });
        let was_half_open = entry.half_open_in_flight;
        entry.half_open_in_flight = false;
        entry.half_open_started_at = None;
        entry.last_updated = now;
        entry.consecutive_failures = entry.consecutive_failures.saturating_add(1);
        if was_half_open || entry.consecutive_failures >= threshold.max(1) {
            entry.open_until = Some(now + cooldown);
        }
    }

    pub fn record_default_failure(&self, service: &str) {
        self.record_failure(
            service,
            UPSTREAM_BREAKER_FAILURE_THRESHOLD,
            UPSTREAM_BREAKER_COOLDOWN,
        );
    }

    pub fn len(&self) -> usize {
        self.states.lock().unwrap_or_else(|e| e.into_inner()).len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Return a sorted point-in-time snapshot of all tracked upstream circuit breakers for admin diagnostics.
    pub fn snapshot(&self) -> Vec<(String, &'static str, u32)> {
        let now = Instant::now();
        let guard = self.states.lock().unwrap_or_else(|e| e.into_inner());
        let mut out: Vec<(String, &'static str, u32)> = guard
            .iter()
            .map(|(name, st)| {
                let state = if st.open_until.is_some_and(|u| u > now) {
                    "open"
                } else if st.half_open_in_flight {
                    "half_open"
                } else {
                    "closed"
                };
                (name.clone(), state, st.consecutive_failures)
            })
            .collect();
        out.sort_by(|a, b| a.0.cmp(&b.0));
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn half_open_admits_single_probe_and_reopens_on_probe_failure() {
        let breaker = UpstreamCircuitBreaker::new();
        let svc = "test:upstream";
        let cooldown = Duration::from_millis(25);

        assert!(!breaker.is_open(svc));
        breaker.record_failure(svc, 2, cooldown);
        assert!(!breaker.is_open(svc));
        breaker.record_failure(svc, 2, cooldown);
        assert!(breaker.is_open(svc), "breaker should open at threshold");

        tokio::time::sleep(Duration::from_millis(35)).await;

        // Cooldown expired: first caller gets half-open probe slot; second concurrent caller is blocked
        assert!(
            !breaker.is_open(svc),
            "first caller after cooldown must be admitted for half-open probe"
        );
        assert!(
            breaker.is_open(svc),
            "second concurrent caller during half-open probe must remain blocked"
        );

        // Probe failure immediately re-opens breaker
        breaker.record_failure(svc, 2, cooldown);
        assert!(
            breaker.is_open(svc),
            "failed half-open probe must re-open breaker immediately"
        );

        tokio::time::sleep(Duration::from_millis(35)).await;
        assert!(!breaker.is_open(svc));
        breaker.record_success(svc);
        assert!(!breaker.is_open(svc));
        assert_eq!(breaker.len(), 0);
    }

    #[test]
    fn circuit_breaker_enforces_capacity_bound() {
        let breaker = UpstreamCircuitBreaker::with_capacity(4);
        for idx in 0..20 {
            breaker.record_failure(&format!("svc:{idx}"), 1, Duration::from_secs(60));
        }
        assert!(
            breaker.len() <= 4,
            "breaker map must stay bounded at capacity (got {})",
            breaker.len()
        );
    }
}
