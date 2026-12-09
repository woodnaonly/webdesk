use sqlx::SqlitePool;

use crate::{
    db::{
        is_seed_initialized, mark_seed_initialized, SEED_FLAG_DIRECTORY_CATEGORIES,
        SEED_FLAG_DIRECTORY_LINKS, SEED_FLAG_WALLPAPERS,
    },
    error::AppError,
    models::{load_presets_file, PresetsFile, RoleCategory},
};

const EMBEDDED_PRESETS_JSON: &str = include_str!("../../docs/presets.json");

/// Load presets from disk (`presets_path` or common relative locations),
/// falling back to the compile-time embedded `docs/presets.json`.
pub fn load_presets_with_fallback(presets_path: &str) -> Result<PresetsFile, AppError> {
    if let Some(presets) = load_presets_file(presets_path) {
        return Ok(presets);
    }

    serde_json::from_str::<PresetsFile>(EMBEDDED_PRESETS_JSON)
        .map_err(|e| AppError::Internal(format!("failed to parse embedded presets.json: {e}")))
}

/// Idempotently seed `directory_categories`, `directory_links`, and `wallpapers`
/// from `docs/presets.json` when the corresponding tables are empty.
pub async fn seed_if_needed(pool: &SqlitePool, presets_path: &str) -> Result<(), AppError> {
    let presets = load_presets_with_fallback(presets_path)?;
    seed_if_needed_with_presets(pool, &presets).await
}

/// Idempotently seed preset tables using an already-loaded `PresetsFile`.
pub async fn seed_if_needed_with_presets(
    pool: &SqlitePool,
    presets: &PresetsFile,
) -> Result<(), AppError> {
    let cat_seeded = is_seed_initialized(pool, SEED_FLAG_DIRECTORY_CATEGORIES).await?;
    let link_seeded = is_seed_initialized(pool, SEED_FLAG_DIRECTORY_LINKS).await?;
    let wall_seeded = is_seed_initialized(pool, SEED_FLAG_WALLPAPERS).await?;

    let cat_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM directory_categories")
        .fetch_one(pool)
        .await?;
    let link_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM directory_links")
        .fetch_one(pool)
        .await?;
    let wall_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM wallpapers")
        .fetch_one(pool)
        .await?;

    if cat_count > 0 && !cat_seeded {
        mark_seed_initialized(pool, SEED_FLAG_DIRECTORY_CATEGORIES).await?;
    }
    if link_count > 0 && !link_seeded {
        mark_seed_initialized(pool, SEED_FLAG_DIRECTORY_LINKS).await?;
    }
    if wall_count > 0 && !wall_seeded {
        mark_seed_initialized(pool, SEED_FLAG_WALLPAPERS).await?;
    }

    let need_cat = cat_count == 0 && !cat_seeded;
    let need_link = link_count == 0 && !link_seeded;
    let need_wall = wall_count == 0 && !wall_seeded;

    if !need_cat && !need_link && !need_wall {
        return Ok(());
    }

    if need_cat {
        let mut tx = pool.begin().await?;
        for (idx, cat) in presets.categories.iter().enumerate() {
            let sort_order = if cat.sort_order > 0 {
                cat.sort_order
            } else {
                (idx + 1) as i64
            };
            sqlx::query(
                r#"
                INSERT OR IGNORE INTO directory_categories (id, name, kind, icon, sort_order)
                VALUES (?1, ?2, 'category', ?3, ?4)
                "#,
            )
            .bind(&cat.id)
            .bind(&cat.name)
            .bind(&cat.icon)
            .bind(sort_order)
            .execute(&mut *tx)
            .await?;
        }

        let roles = presets.roles.clone().unwrap_or_else(default_roles);
        for (idx, role) in roles.iter().enumerate() {
            let sort_order = if role.sort_order > 0 {
                role.sort_order
            } else {
                (idx + 1) as i64
            };
            // Prefix role IDs to avoid colliding with primary category IDs (e.g., "ops")
            let db_id = format!("role:{}", role.id);
            sqlx::query(
                r#"
                INSERT OR IGNORE INTO directory_categories (id, name, kind, icon, sort_order)
                VALUES (?1, ?2, 'role', NULL, ?3)
                "#,
            )
            .bind(&db_id)
            .bind(&role.name)
            .bind(sort_order)
            .execute(&mut *tx)
            .await?;
        }

        tx.commit().await?;
        mark_seed_initialized(pool, SEED_FLAG_DIRECTORY_CATEGORIES).await?;
        tracing::info!(
            categories = presets.categories.len(),
            roles = roles.len(),
            "Seeded directory_categories"
        );
    }

    if need_link {
        let mut tx = pool.begin().await?;
        for (idx, link) in presets.directory_links.iter().enumerate() {
            let sort_order = (idx + 1) as i64;
            sqlx::query(
                r#"
                INSERT OR IGNORE INTO directory_links
                    (id, name, url, description, category_id, role_tag, icon, bg_color, icon_text, sort_order)
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                "#,
            )
            .bind(&link.id)
            .bind(&link.name)
            .bind(&link.url)
            .bind(&link.description)
            .bind(&link.category_id)
            .bind(&link.role_tag)
            .bind(&link.icon)
            .bind(&link.bg_color)
            .bind(&link.icon_text)
            .bind(sort_order)
            .execute(&mut *tx)
            .await?;
        }

        tx.commit().await?;
        mark_seed_initialized(pool, SEED_FLAG_DIRECTORY_LINKS).await?;
        tracing::info!(
            links = presets.directory_links.len(),
            "Seeded directory_links"
        );
    }

    if need_wall {
        let mut tx = pool.begin().await?;
        for (idx, wp) in presets.solid_wallpapers.iter().enumerate() {
            let sort_order = (idx + 1) as i64;
            sqlx::query(
                r#"
                INSERT OR IGNORE INTO wallpapers
                    (id, category, type, title, url, thumbnail, fallback_color, copyright, sort_order)
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                "#,
            )
            .bind(&wp.id)
            .bind(&wp.category)
            .bind(&wp.wallpaper_type)
            .bind(&wp.title)
            .bind(&wp.url)
            .bind(&wp.thumbnail)
            .bind(&wp.fallback_color)
            .bind(&wp.copyright)
            .bind(sort_order)
            .execute(&mut *tx)
            .await?;
        }

        for (idx, wp) in presets.curated_wallpapers.iter().enumerate() {
            let sort_order = (idx + 1) as i64;
            sqlx::query(
                r#"
                INSERT OR IGNORE INTO wallpapers
                    (id, category, type, title, url, thumbnail, fallback_color, copyright, sort_order)
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                "#,
            )
            .bind(&wp.id)
            .bind(&wp.category)
            .bind(&wp.wallpaper_type)
            .bind(&wp.title)
            .bind(&wp.url)
            .bind(&wp.thumbnail)
            .bind(&wp.fallback_color)
            .bind(&wp.copyright)
            .bind(sort_order)
            .execute(&mut *tx)
            .await?;
        }

        tx.commit().await?;
        mark_seed_initialized(pool, SEED_FLAG_WALLPAPERS).await?;
        tracing::info!(
            solid = presets.solid_wallpapers.len(),
            curated = presets.curated_wallpapers.len(),
            "Seeded wallpapers"
        );
    }

    Ok(())
}

fn default_roles() -> Vec<RoleCategory> {
    vec![
        RoleCategory {
            id: "recommended".to_string(),
            name: "推荐".to_string(),
            sort_order: 1,
        },
        RoleCategory {
            id: "pm".to_string(),
            name: "产品经理".to_string(),
            sort_order: 2,
        },
        RoleCategory {
            id: "ops".to_string(),
            name: "运营".to_string(),
            sort_order: 3,
        },
        RoleCategory {
            id: "designer".to_string(),
            name: "设计师".to_string(),
            sort_order: 4,
        },
        RoleCategory {
            id: "dev".to_string(),
            name: "编程".to_string(),
            sort_order: 5,
        },
        RoleCategory {
            id: "legal".to_string(),
            name: "法律人".to_string(),
            sort_order: 6,
        },
    ]
}
