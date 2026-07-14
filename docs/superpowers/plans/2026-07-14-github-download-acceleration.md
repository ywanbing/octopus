# GitHub 下载镜像加速实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 预置一条用户可编辑的 GitHub 下载加速配置，并从展示和下载解析两层保证 Gitee 资源不使用镜像。

**Architecture:** 使用一次性 SQLite 迁移写入普通镜像记录，因此现有设置界面无需新增模型或控件。仓储层根据资源所属项目的 `SourceKind` 生成下载来源，下载解析层再次校验来源，防止绕过界面让 Gitee 资源使用镜像。

**Tech Stack:** Rust 2021、SQLx 0.8、SQLite、Tokio 集成测试、Tauri 2

## Global Constraints

- 默认镜像 ID 必须是 `builtin-github-accelerator`。
- 默认名称必须是 `GitHub 加速`。
- 默认 URL 模板必须是 `https://gh-proxy.com/{url}`。
- 默认镜像必须启用并排在第一条。
- 用户必须能通过现有镜像设置修改、停用或删除默认镜像；删除后不得在启动时恢复。
- GitHub 资源允许原始地址和已启用镜像；Gitee 资源只允许原始地址。
- 不改变 canonical/no-proxy 网络路由，不增加平台适用字段，不改变 GitHub API 同步路径。
- 只运行涉及文件的 Rust 集成测试；不得运行项目级全量测试套件。
- Git 提交信息必须使用中文。

---

### Task 1: 迁移并持久化默认 GitHub 加速配置

**Files:**
- Create: `src-tauri/migrations/0005_github_download_accelerator.sql`
- Modify: `src-tauri/build.rs:1-4`
- Modify: `src-tauri/tests/repository_persistence.rs:91-178`

**Interfaces:**
- Consumes: SQLx 嵌入式迁移目录 `src-tauri/migrations`；现有 `download_mirrors(id, name, url_template, enabled, sort_order, created_at, updated_at)` 表。
- Produces: 一次性迁移版本 5；普通 `MirrorSetting` 记录 `builtin-github-accelerator`，由现有 `Repository::get_settings` / `persist_settings` 读写。

- [ ] **Step 1: 写出迁移行为的失败测试**

在 `src-tauri/tests/repository_persistence.rs` 的 settings import 中加入 `MirrorSetting`，将现有迁移种子 helper 扩展到版本 4，并加入可选的既有镜像：

```rust
use octopus_lib::settings::{
    AiHeaderRecord, AiProfileRecord, MirrorSetting, TranslationMode,
};

async fn seed_database_through_download_manager_migration(
    path: &Path,
    existing_mirror: Option<(&str, &str, &str, i64)>,
) {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true);
    let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
    let migrations = [
        (1_i64, "init", include_str!("../migrations/0001_init.sql")),
        (2, "settings", include_str!("../migrations/0002_settings.sql")),
        (3, "ai translation", include_str!("fixtures/0003_ai_translation.sql")),
        (4, "download manager", include_str!("../migrations/0004_download_manager.sql")),
    ];

    for (_, _, migration) in migrations {
        connection.execute(migration).await.unwrap();
    }
    if let Some((id, name, url_template, sort_order)) = existing_mirror {
        sqlx::query(
            "INSERT INTO download_mirrors(
                id,name,url_template,enabled,sort_order,created_at,updated_at
             ) VALUES(?,?,?,1,?, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
        )
        .bind(id)
        .bind(name)
        .bind(url_template)
        .bind(sort_order)
        .execute(&mut connection)
        .await
        .unwrap();
    }
    connection
        .execute(
            "CREATE TABLE _sqlx_migrations (
                version BIGINT PRIMARY KEY,
                description TEXT NOT NULL,
                installed_on TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                success BOOLEAN NOT NULL,
                checksum BLOB NOT NULL,
                execution_time BIGINT NOT NULL
            )",
        )
        .await
        .unwrap();
    for (version, description, migration) in migrations {
        sqlx::query(
            "INSERT INTO _sqlx_migrations(version, description, success, checksum, execution_time)
             VALUES(?, ?, TRUE, ?, 0)",
        )
        .bind(version)
        .bind(description)
        .bind(Sha384::digest(migration.as_bytes()).to_vec())
        .execute(&mut connection)
        .await
        .unwrap();
    }
    connection.close().await.unwrap();
}
```

同步把现有 `opens_database_created_through_ai_translation_migration` 改名为 `opens_database_created_through_download_manager_migration`，调用新 helper 时传 `None`。

随后加入三个测试：

```rust
#[tokio::test]
async fn fresh_database_seeds_editable_github_accelerator_without_restoring_deletion() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("octopus.sqlite");
    let repo = Repository::new_file(&path).await.unwrap();

    assert_eq!(
        repo.get_settings().await.unwrap().mirrors,
        vec![MirrorSetting {
            id: "builtin-github-accelerator".into(),
            name: "GitHub 加速".into(),
            url_template: "https://gh-proxy.com/{url}".into(),
            enabled: true,
            sort_order: 0,
        }]
    );

    let mut settings = repo.get_settings().await.unwrap();
    settings.mirrors[0].url_template = "https://user.example/{url}".into();
    repo.persist_settings(&settings).await.unwrap();
    assert_eq!(
        repo.get_settings().await.unwrap().mirrors[0].url_template,
        "https://user.example/{url}"
    );

    settings.mirrors.clear();
    repo.persist_settings(&settings).await.unwrap();
    repo.close().await;

    let reopened = Repository::new_file(&path).await.unwrap();
    assert!(reopened.get_settings().await.unwrap().mirrors.is_empty());
}

#[tokio::test]
async fn github_accelerator_migration_prepends_default_and_preserves_existing_order() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("octopus.sqlite");
    seed_database_through_download_manager_migration(
        &path,
        Some(("custom", "Custom", "https://custom.example/{url}", 0)),
    )
    .await;

    let mirrors = Repository::new_file(&path).await.unwrap().get_settings().await.unwrap().mirrors;

    assert_eq!(mirrors[0].id, "builtin-github-accelerator");
    assert_eq!(mirrors[0].sort_order, 0);
    assert_eq!(mirrors[1].id, "custom");
    assert_eq!(mirrors[1].sort_order, 1);
}

#[tokio::test]
async fn github_accelerator_migration_does_not_overwrite_same_name_or_reorder_user_data() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("octopus.sqlite");
    seed_database_through_download_manager_migration(
        &path,
        Some(("user-owned", "GitHub 加速", "https://user.example/{url}", 7)),
    )
    .await;

    let mirrors = Repository::new_file(&path).await.unwrap().get_settings().await.unwrap().mirrors;

    assert_eq!(mirrors.len(), 1);
    assert_eq!(mirrors[0].id, "user-owned");
    assert_eq!(mirrors[0].url_template, "https://user.example/{url}");
    assert_eq!(mirrors[0].sort_order, 7);
}
```

- [ ] **Step 2: 运行测试并确认按预期失败**

Run:

```bash
cd src-tauri && cargo test --test repository_persistence github_accelerator -- --nocapture
```

Expected: FAIL；全新数据库没有 `builtin-github-accelerator`，或升级数据库没有将其插入。

- [ ] **Step 3: 编写最小迁移实现**

创建 `src-tauri/migrations/0005_github_download_accelerator.sql`：

```sql
UPDATE download_mirrors
SET sort_order = sort_order + 1
WHERE NOT EXISTS (
    SELECT 1
    FROM download_mirrors
    WHERE id = 'builtin-github-accelerator'
       OR name = 'GitHub 加速'
);

INSERT INTO download_mirrors(
    id,
    name,
    url_template,
    enabled,
    sort_order,
    created_at,
    updated_at
)
SELECT
    'builtin-github-accelerator',
    'GitHub 加速',
    'https://gh-proxy.com/{url}',
    1,
    0,
    strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
    strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
WHERE NOT EXISTS (
    SELECT 1
    FROM download_mirrors
    WHERE id = 'builtin-github-accelerator'
       OR name = 'GitHub 加速'
);
```

同时让稳定版 Rust 在新增迁移时重新展开 `sqlx::migrate!`。在 `src-tauri/build.rs` 加入：

```rust
println!("cargo:rerun-if-changed=migrations");
```

没有该构建触发器时，仅新增 SQL 文件不会使 Cargo 重新运行 SQLx 过程宏，当前进程会继续使用旧的嵌入式迁移集合。

- [ ] **Step 4: 运行迁移测试并确认通过**

Run:

```bash
cd src-tauri && cargo test --test repository_persistence github_accelerator -- --nocapture
```

Expected: 3 个 `github_accelerator` 测试 PASS。

再运行受 helper 改名影响的升级测试：

```bash
cd src-tauri && cargo test --test repository_persistence opens_database_created_through_download_manager_migration -- --nocapture
```

Expected: PASS。

- [ ] **Step 5: 提交迁移与测试**

```bash
git add src-tauri/build.rs src-tauri/migrations/0005_github_download_accelerator.sql src-tauri/tests/repository_persistence.rs
git commit -m "功能：预置 GitHub 下载加速配置"
```

---

### Task 2: 按项目来源限制镜像展示与下载

**Files:**
- Modify: `src-tauri/src/db/repository.rs:18-31,380-475`
- Modify: `src-tauri/src/downloads.rs:58-128`
- Modify: `src-tauri/tests/asset_download.rs:1-180`

**Interfaces:**
- Consumes: `SourceKind::{Github,Gitee}`；迁移生成的镜像 ID `builtin-github-accelerator`；现有 `Repository::get_release`、`load_asset_download_snapshot`、`resolve_download`、`create_download_task`。
- Produces: `AssetDownloadSnapshot.source: SourceKind`；`DownloadError::InvalidSource`，稳定错误码 `invalid_download_source`；GitHub/Gitee 一致的后端下载来源约束。

- [ ] **Step 1: 写出来源过滤和防绕过的失败测试**

在 `src-tauri/tests/asset_download.rs` 的 downloads import 中加入 `create_download_task`。将现有 Release 创建部分提取为可指定来源、且不改写设置的 helper：

```rust
async fn insert_asset_fixture(
    repo: &Repository,
    source: SourceKind,
    download_url: String,
) -> String {
    let group = repo.ensure_default_group().await.unwrap();
    let project = repo
        .add_or_move_project(&group.id, source, "octocat", "octopus")
        .await
        .unwrap();
    let release = CanonicalRelease {
        source,
        external_id: "release-external".into(),
        tag_name: "v1.0.0".into(),
        title: Some("Release".into()),
        original_body: "notes".into(),
        published_at: Some("2026-01-01T00:00:00Z".into()),
        source_url: None,
        author_name: None,
        is_draft: false,
        is_prerelease: false,
        metadata_json: "{}".into(),
        assets: vec![CanonicalAsset {
            external_id: "asset-external".into(),
            name: "octopus.bin".into(),
            download_url,
            content_type: Some("application/octet-stream".into()),
            size_bytes: None,
            download_count: Some(9),
        }],
    };
    let release_id = repo.upsert_release_with_assets(&project.id, &release).await.unwrap();
    repo.get_release(&release_id).await.unwrap().assets[0].id.clone()
}

async fn release_fixture_for_source(
    source: SourceKind,
    download_url: String,
    mirrors: Vec<MirrorSetting>,
) -> (Repository, NetworkClients, String) {
    let repo = Repository::new_in_memory().await.unwrap();
    let asset_id = insert_asset_fixture(&repo, source, download_url).await;
    let mut settings = SettingsRecord::default();
    settings.mirrors = mirrors;
    repo.persist_settings(&settings).await.unwrap();
    let clients = NetworkClients::build(&settings).unwrap();
    (repo, clients, asset_id)
}

async fn release_fixture(
    download_url: String,
    mirrors: Vec<MirrorSetting>,
) -> (Repository, NetworkClients, String) {
    release_fixture_for_source(SourceKind::Github, download_url, mirrors).await
}
```

加入以下测试：

```rust
#[tokio::test]
async fn release_asset_sources_include_mirrors_for_github_but_only_original_for_gitee() {
    let mirrors = vec![mirror(
        "mirror",
        "Mirror",
        "https://mirror.example/{url}".into(),
        true,
        0,
    )];
    let (github_repo, _, github_asset_id) = release_fixture_for_source(
        SourceKind::Github,
        "https://github.com/octocat/octopus/releases/download/v1/octopus.bin".into(),
        mirrors.clone(),
    )
    .await;
    let (gitee_repo, _, gitee_asset_id) = release_fixture_for_source(
        SourceKind::Gitee,
        "https://gitee.com/octocat/octopus/releases/download/v1/octopus.bin".into(),
        mirrors,
    )
    .await;

    let github_release_id = github_repo.list_groups().await.unwrap()[0].projects[0]
        .latest_release_id.clone().unwrap();
    let gitee_release_id = gitee_repo.list_groups().await.unwrap()[0].projects[0]
        .latest_release_id.clone().unwrap();
    let github_asset = github_repo.get_release(&github_release_id).await.unwrap().assets
        .into_iter().find(|asset| asset.id == github_asset_id).unwrap();
    let gitee_asset = gitee_repo.get_release(&gitee_release_id).await.unwrap().assets
        .into_iter().find(|asset| asset.id == gitee_asset_id).unwrap();

    assert_eq!(
        github_asset.download_sources.into_iter().map(|source| source.id).collect::<Vec<_>>(),
        vec!["original", "mirror"]
    );
    assert_eq!(
        gitee_asset.download_sources.into_iter().map(|source| source.id).collect::<Vec<_>>(),
        vec!["original"]
    );
}

#[tokio::test]
async fn builtin_github_accelerator_resolves_default_template_without_proxy() {
    let repo = Repository::new_in_memory().await.unwrap();
    let canonical = "https://github.com/octocat/octopus/releases/download/v1/octopus.bin";
    let asset_id = insert_asset_fixture(&repo, SourceKind::Github, canonical.into()).await;

    let resolved = resolve_download(&repo, &asset_id, "builtin-github-accelerator")
        .await
        .unwrap();

    assert_eq!(resolved.source_kind, DownloadSourceKind::Mirror);
    assert_eq!(resolved.source_name.as_deref(), Some("GitHub 加速"));
    assert_eq!(
        resolved.resolved_url.as_str(),
        format!("https://gh-proxy.com/{canonical}")
    );
    assert_eq!(resolved.route, DownloadRoute::NoProxy);
}

#[tokio::test]
async fn gitee_mirror_source_is_rejected_before_task_or_file_creation() {
    let (repo, _, asset_id) = release_fixture_for_source(
        SourceKind::Gitee,
        "https://gitee.com/octocat/octopus/releases/download/v1/octopus.bin".into(),
        vec![mirror(
            "mirror",
            "Mirror",
            "https://mirror.example/{url}".into(),
            true,
            0,
        )],
    )
    .await;
    let temp = tempfile::tempdir().unwrap();
    let mut settings = repo.get_settings().await.unwrap();
    settings.download_directory = Some(temp.path().to_string_lossy().into_owned());
    repo.persist_settings(&settings).await.unwrap();

    let resolve_error = resolve_download(&repo, &asset_id, "mirror").await.unwrap_err();
    let task_error = create_download_task(&repo, &asset_id, "mirror").await.unwrap_err();

    assert_eq!(code(&resolve_error), "invalid_download_source");
    assert_eq!(code(&task_error), "invalid_download_source");
    assert!(repo.list_download_tasks().await.unwrap().is_empty());
    assert!(entries(temp.path()).is_empty());
}
```

- [ ] **Step 2: 运行测试并确认按预期失败**

Run:

```bash
cd src-tauri && cargo test --test asset_download release_asset_sources_include_mirrors_for_github_but_only_original_for_gitee -- --nocapture
cd src-tauri && cargo test --test asset_download builtin_github_accelerator_resolves_default_template_without_proxy -- --nocapture
cd src-tauri && cargo test --test asset_download gitee_mirror_source_is_rejected_before_task_or_file_creation -- --nocapture
```

Expected:

- 来源列表测试 FAIL：Gitee 仍返回镜像。
- 默认模板测试在 Task 1 完成后 PASS；它是迁移与解析链路的集成保护。
- Gitee 防绕过测试 FAIL：`resolve_download` 仍接受镜像，且没有 `invalid_download_source` 错误码。

- [ ] **Step 3: 将项目来源加入下载快照**

在 `src-tauri/src/db/repository.rs` 修改 `AssetDownloadSnapshot`：

```rust
pub struct AssetDownloadSnapshot {
    pub asset_id: String,
    pub project_name: String,
    pub release_tag: String,
    pub file_name: String,
    pub original_url: String,
    pub source: SourceKind,
}
```

将 `load_asset_download_snapshot` 查询改为包含 `p.source AS project_source`，并严格解析现有枚举：

```rust
let row = sqlx::query(
    "SELECT a.id AS asset_id,
            p.display_name AS project_name,
            p.source AS project_source,
            r.tag_name AS release_tag,
            a.name AS file_name,
            a.download_url AS original_url
     FROM release_assets a
     JOIN releases r ON r.id=a.release_id
     JOIN projects p ON p.id=r.project_id
     WHERE a.id=?",
)
.bind(asset_id)
.fetch_optional(&self.pool)
.await?
.ok_or(RepositoryError::NotFound)?;
let project_source: String = row.get("project_source");

Ok(AssetDownloadSnapshot {
    asset_id: row.get("asset_id"),
    project_name: row.get("project_name"),
    release_tag: row.get("release_tag"),
    file_name: row.get("file_name"),
    original_url: row.get("original_url"),
    source: SourceKind::try_from(project_source.as_str()).map_err(RepositoryError::Source)?,
})
```

- [ ] **Step 4: 在仓储层按项目来源生成下载来源**

将 `get_release` 的 Release 查询改为带项目来源：

```rust
let row = sqlx::query(
    "SELECT r.*, p.source AS project_source
     FROM releases r
     JOIN projects p ON p.id=r.project_id
     WHERE r.id=?",
)
.bind(release_id)
.fetch_one(&self.pool)
.await?;
let project_source: String = row.get("project_source");
let project_source = SourceKind::try_from(project_source.as_str())
    .map_err(RepositoryError::Source)?;
```

始终先加入 `original`，只有 GitHub 才查询并追加镜像：

```rust
let mut sources = vec![DownloadSourceView {
    id: "original".into(),
    kind: "original".into(),
    name: None,
}];
if project_source == SourceKind::Github {
    let mirror_rows = sqlx::query(
        "SELECT id,name FROM download_mirrors WHERE enabled=1 ORDER BY sort_order,id",
    )
    .fetch_all(&self.pool)
    .await?;
    sources.reserve(mirror_rows.len());
    sources.extend(mirror_rows.into_iter().map(|mirror| DownloadSourceView {
        id: mirror.get("id"),
        kind: "mirror".into(),
        name: Some(mirror.get("name")),
    }));
}
```

保持资源 DTO、TypeScript 模型和前端按钮渲染不变。

- [ ] **Step 5: 在下载解析层拒绝 Gitee 镜像**

在 `src-tauri/src/downloads.rs` 增加错误变体和稳定错误码：

```rust
#[error("download source is not valid for this project")]
InvalidSource,
```

```rust
Self::InvalidSource => "invalid_download_source",
```

在 `resolve_download` 的镜像分支读取镜像前加入来源校验：

```rust
} else {
    if asset.source != crate::providers::SourceKind::Github {
        return Err(DownloadError::InvalidSource);
    }
    let mirror = repo
        .load_download_mirror(source_id)
        .await
        .map_err(map_mirror_error)?;
```

这保证 Gitee 请求在镜像查询、任务写入和临时文件预留前终止。

- [ ] **Step 6: 运行相关下载测试并确认通过**

Run:

```bash
cd src-tauri && cargo test --test asset_download -- --nocapture
```

Expected: 所有 `asset_download` 测试 PASS，包括新增的来源过滤、默认模板和 Gitee 防绕过测试。

- [ ] **Step 7: 运行迁移与下载联合回归**

Run:

```bash
cd src-tauri && cargo test --test repository_persistence --test asset_download -- --nocapture
```

Expected: 两个受影响集成测试目标全部 PASS，无 panic、无失败测试。

- [ ] **Step 8: 提交来源约束与测试**

```bash
git add src-tauri/src/db/repository.rs src-tauri/src/downloads.rs src-tauri/tests/asset_download.rs
git commit -m "功能：仅为 GitHub 资源提供镜像下载"
```
