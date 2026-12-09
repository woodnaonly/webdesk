use std::{
    cmp::Reverse,
    collections::{BinaryHeap, HashMap},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
};

use chrono::{DateTime, Utc};

pub const MAX_MEMORY_CACHE_ENTRIES: usize = 2048;
pub const MAX_MEMORY_CACHE_ENTRY_BYTES: usize = 256 * 1024; // 256 KB per-entry L1 cap
pub const MAX_MEMORY_CACHE_TOTAL_BYTES: usize = 32 * 1024 * 1024; // 32 MB total L1 RAM byte budget
pub const MAX_MEMORY_CACHE_TTL_SECS: i64 = 900; // 15-minute max TTL in memory cache (longer TTLs persist in SQLite)
const MEMORY_CACHE_ENTRY_OVERHEAD_BYTES: usize = 128;

/// Iteratively estimate the serialized JSON byte footprint of a `serde_json::Value`,
/// short-circuiting as soon as the accumulator exceeds `limit`.
pub(crate) fn exceeds_json_byte_limit(root: &serde_json::Value, limit: usize) -> bool {
    let mut total = 0usize;
    let mut stack = vec![root];
    while let Some(node) = stack.pop() {
        let delta = match node {
            serde_json::Value::Null => 4,
            serde_json::Value::Bool(b) => {
                if *b {
                    4
                } else {
                    5
                }
            }
            serde_json::Value::Number(_) => 16,
            serde_json::Value::String(s) => s.len().saturating_add(2),
            serde_json::Value::Array(items) => {
                for item in items {
                    stack.push(item);
                }
                items.len().saturating_add(2)
            }
            serde_json::Value::Object(map) => {
                let mut key_bytes = 2usize;
                for (k, v) in map {
                    key_bytes = key_bytes.saturating_add(k.len().saturating_add(4));
                    stack.push(v);
                }
                key_bytes
            }
        };
        total = total.saturating_add(delta);
        if total > limit {
            return true;
        }
    }
    false
}

#[derive(Debug)]
pub struct MemoryCacheEntry {
    pub value_json: Arc<str>,
    pub expires_at: DateTime<Utc>,
    pub estimated_bytes: usize,
    pub last_access_seq: AtomicU64,
}

impl Clone for MemoryCacheEntry {
    fn clone(&self) -> Self {
        Self {
            value_json: Arc::clone(&self.value_json),
            expires_at: self.expires_at,
            estimated_bytes: self.estimated_bytes,
            last_access_seq: AtomicU64::new(self.last_access_seq.load(Ordering::Relaxed)),
        }
    }
}

/// Byte- and count-bounded L1 memory cache storing compact serialized JSON (`Arc<str>`)
/// with exact O(log N) lazy min-heap LRU eviction so reads only need a shared `RwLock::read`
/// and writes never perform full-map O(N) scans under the global write lock.
#[derive(Debug, Default)]
pub struct BoundedMemoryCache {
    entries: HashMap<String, MemoryCacheEntry>,
    lru_heap: BinaryHeap<Reverse<(u64, String)>>,
    total_bytes: usize,
}

impl BoundedMemoryCache {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn total_bytes(&self) -> usize {
        self.total_bytes
    }

    pub fn get(&self, key: &str) -> Option<&MemoryCacheEntry> {
        self.entries.get(key)
    }

    pub fn clear(&mut self) -> usize {
        let removed = self.entries.len();
        self.entries.clear();
        self.lru_heap.clear();
        self.total_bytes = 0;
        removed
    }

    fn rebuild_heap(&mut self) {
        self.lru_heap.clear();
        for (k, entry) in &self.entries {
            let seq = entry.last_access_seq.load(Ordering::Relaxed);
            self.lru_heap.push(Reverse((seq, k.clone())));
        }
    }

    fn compact_heap_if_needed(&mut self) {
        let threshold = self.entries.len().saturating_mul(2).max(64);
        if self.lru_heap.len() > threshold {
            self.rebuild_heap();
        }
    }

    fn remove_key(&mut self, key: &str) -> bool {
        if let Some(removed) = self.entries.remove(key) {
            self.total_bytes = self.total_bytes.saturating_sub(removed.estimated_bytes);
            true
        } else {
            false
        }
    }

    fn evict_one(&mut self, now: DateTime<Utc>) -> bool {
        while let Some(Reverse((recorded_seq, candidate_key))) = self.lru_heap.pop() {
            let Some(entry) = self.entries.get(&candidate_key) else {
                continue;
            };
            if entry.expires_at <= now {
                self.remove_key(&candidate_key);
                return true;
            }
            let current_seq = entry.last_access_seq.load(Ordering::Relaxed);
            if current_seq > recorded_seq {
                // Accessed more recently since heap insertion; re-insert with latest seq.
                self.lru_heap.push(Reverse((current_seq, candidate_key)));
                continue;
            }
            // Exact global minimum `last_access_seq` -> evict.
            self.remove_key(&candidate_key);
            return true;
        }
        // Fallback if heap was unexpectedly empty while entries remain
        if let Some(any_key) = self.entries.keys().next().cloned() {
            return self.remove_key(&any_key);
        }
        false
    }

    pub fn prune_expired(&mut self, now: DateTime<Utc>) {
        let before = self.entries.len();
        self.entries.retain(|_, entry| entry.expires_at > now);
        if self.entries.len() != before {
            self.total_bytes = self
                .entries
                .values()
                .fold(0usize, |acc, e| acc.saturating_add(e.estimated_bytes));
            self.rebuild_heap();
        }
    }

    pub(crate) fn insert(
        &mut self,
        key: String,
        value_json: Arc<str>,
        expires_at: DateTime<Utc>,
        seq: u64,
        now: DateTime<Utc>,
    ) {
        let estimated_bytes = key
            .len()
            .saturating_add(value_json.len())
            .saturating_add(MEMORY_CACHE_ENTRY_OVERHEAD_BYTES);

        if estimated_bytes > MAX_MEMORY_CACHE_TOTAL_BYTES {
            return;
        }

        // Remove existing version of the same key first so total_bytes stays exact.
        self.remove_key(&key);

        while !self.entries.is_empty()
            && (self.entries.len() >= MAX_MEMORY_CACHE_ENTRIES
                || self.total_bytes.saturating_add(estimated_bytes) > MAX_MEMORY_CACHE_TOTAL_BYTES)
        {
            if !self.evict_one(now) {
                break;
            }
        }

        self.total_bytes = self.total_bytes.saturating_add(estimated_bytes);
        self.lru_heap.push(Reverse((seq, key.clone())));
        self.entries.insert(
            key,
            MemoryCacheEntry {
                value_json,
                expires_at,
                estimated_bytes,
                last_access_seq: AtomicU64::new(seq),
            },
        );
        self.compact_heap_if_needed();
    }
}
