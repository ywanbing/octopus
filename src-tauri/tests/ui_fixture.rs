#![cfg(debug_assertions)]

use octopus_lib::db::models::{DownloadFailure, DownloadStatus, DownloadTaskView, NewDownloadTask};
use octopus_lib::db::repository::Repository;
use octopus_lib::download_manager::{DownloadManager, DownloadNotifier, SystemClock};
use octopus_lib::network::NetworkClients;
use octopus_lib::providers::{CanonicalAsset, CanonicalRelease, SourceKind};
use octopus_lib::settings::{
    MirrorSetting, SettingsRecord, TranslationMode, TranslationProviderId,
    TranslationProviderRecord,
};
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{Connection, Row, SqliteConnection};
use std::env;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::RwLock;

const FIXTURE_DIR_ENV: &str = "OCTOPUS_UI_FIXTURE_DIR";
const FIXTURE_DIR_BASENAME: &str = "octopus-ui-fixture";
const RELEASE_BODY: &str = "### Fixed\n- deterministic release notes";
const LOCAL_ENDPOINT: &str = "http://127.0.0.1:18765";
const ASSET_URL: &str = "http://127.0.0.1:18765/original/fixture.bin";
const MIRROR_TEMPLATE: &str = "http://127.0.0.1:18765/mirror/{url}";
const COMPLETED_TASK_ID: &str = "11111111-1111-4111-8111-111111111111";
const FAILED_TASK_ID: &str = "22222222-2222-4222-8222-222222222222";
const INTERRUPTED_TASK_ID: &str = "33333333-3333-4333-8333-333333333333";
const MIRROR_URL: &str =
    "http://127.0.0.1:18765/mirror/http://127.0.0.1:18765/original/fixture.bin";
const COMPLETED_PAYLOAD: &[u8] = b"deterministic fixture!!!";

#[derive(Default)]
struct SilentNotifier;

impl DownloadNotifier for SilentNotifier {
    fn notify(&self, _task: DownloadTaskView) {}
}

struct RestoredEnv {
    name: &'static str,
    previous: Option<OsString>,
}

impl RestoredEnv {
    fn capture(name: &'static str) -> Self {
        Self {
            name,
            previous: env::var_os(name),
        }
    }
}

impl Drop for RestoredEnv {
    fn drop(&mut self) {
        match &self.previous {
            Some(value) => env::set_var(self.name, value),
            None => env::remove_var(self.name),
        }
    }
}

#[test]
fn fixture_directory_rejects_missing_empty_and_inexact_basename() {
    let _restore = RestoredEnv::capture(FIXTURE_DIR_ENV);
    let parent = tempfile::tempdir().unwrap();
    let cases = [
        (None, "missing environment variable"),
        (Some(PathBuf::new()), "empty path"),
        (
            Some(parent.path().join("octopus-ui-fixture-copy")),
            "inexact basename",
        ),
    ];

    for (value, case) in cases {
        match value {
            Some(path) => env::set_var(FIXTURE_DIR_ENV, path),
            None => env::remove_var(FIXTURE_DIR_ENV),
        }

        assert!(fixture_directory().is_err(), "accepted {case}");
    }
}

#[test]
fn fixture_directory_rejects_a_linked_root_without_deleting_target_files() {
    let _restore = RestoredEnv::capture(FIXTURE_DIR_ENV);
    let parent = tempfile::tempdir().unwrap();
    let target = parent.path().join("fixture-target");
    let linked_root = parent.path().join(FIXTURE_DIR_BASENAME);
    fs::create_dir(&target).unwrap();
    let sentinel = target.join("octopus.sqlite");
    fs::write(&sentinel, b"real user data").unwrap();
    if let Err(error) = create_directory_link(&target, &linked_root) {
        if matches!(
            error.kind(),
            io::ErrorKind::PermissionDenied | io::ErrorKind::Unsupported
        ) {
            return;
        }
        panic!("failed to create fixture-root link: {error}");
    }
    env::set_var(FIXTURE_DIR_ENV, &linked_root);

    assert!(
        fixture_directory().is_err(),
        "accepted a linked fixture root"
    );
    assert_eq!(fs::read(sentinel).unwrap(), b"real user data");
}
#[test]
fn reset_removes_only_whitelisted_and_strict_private_task_files() {
    let parent = tempfile::tempdir().unwrap();
    let fixture = parent.path().join(FIXTURE_DIR_BASENAME);
    fs::create_dir(&fixture).unwrap();
    let part = format!(".fixture.bin.{INTERRUPTED_TASK_ID}.octopus-part");
    let managed = [
        "octopus.sqlite".to_owned(),
        "octopus.sqlite-wal".to_owned(),
        "octopus.sqlite-shm".to_owned(),
        "downloaded-fixture.bin".to_owned(),
        "failed-original.bin".to_owned(),
        "interrupted-fixture.bin".to_owned(),
        part.clone(),
        format!("{part}.octopus-cleanup"),
        format!("{part}.octopus-cleanup-linked"),
        format!("{part}.octopus-cleanup-quarantined"),
        format!("{part}.octopus-cleanup-rollback"),
        format!("{part}.octopus-cleanup-completed"),
        format!("{part}.octopus-cleanup-quarantine"),
    ];
    let preserved = [
        ".notes.octopus-part",
        ".fixture.bin.not-a-uuid.octopus-part",
        ".fixture.bin.33333333-3333-4333-8333-333333333333.octopus-part.bak",
        "visible.33333333-3333-4333-8333-333333333333.octopus-part",
        ".fixture.bin.33333333-3333-4333-8333-333333333333.octopus-part.octopus-cleanup-unknown",
        ".fixture.bin.33333333-3333-4333-8333-333333333333.octopus-cleanup",
        "unknown.bin",
    ];
    for name in managed.iter().map(String::as_str).chain(preserved) {
        fs::write(fixture.join(name), name.as_bytes()).unwrap();
    }

    reset_fixture_directory(&fixture).unwrap();

    for name in managed {
        assert!(!fixture.join(&name).exists(), "reset retained {name}");
    }
    for name in preserved {
        assert_eq!(fs::read(fixture.join(name)).unwrap(), name.as_bytes());
    }
}

#[test]
fn reset_rejects_a_managed_reparse_entry_without_touching_its_target() {
    let parent = tempfile::tempdir().unwrap();
    let fixture = parent.path().join(FIXTURE_DIR_BASENAME);
    fs::create_dir(&fixture).unwrap();
    let target = parent.path().join("outside-data");
    fs::create_dir(&target).unwrap();
    let sentinel = target.join("outside.sqlite");
    fs::write(&sentinel, b"outside fixture data").unwrap();
    if let Err(error) = create_directory_link(&target, &fixture.join("octopus.sqlite")) {
        if matches!(
            error.kind(),
            io::ErrorKind::PermissionDenied | io::ErrorKind::Unsupported
        ) {
            return;
        }
        panic!("failed to create managed reparse entry: {error}");
    }

    assert!(reset_fixture_directory(&fixture).is_err());
    assert_eq!(fs::read(sentinel).unwrap(), b"outside fixture data");
}

#[cfg(unix)]
fn create_directory_link(target: &Path, link: &Path) -> io::Result<()> {
    std::os::unix::fs::symlink(target, link)
}

#[cfg(windows)]
fn create_directory_link(target: &Path, link: &Path) -> io::Result<()> {
    let output = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .output()?;
    if output.status.success() {
        Ok(())
    } else {
        Err(io::Error::new(
            io::ErrorKind::Other,
            String::from_utf8_lossy(&output.stderr).into_owned(),
        ))
    }
}

#[cfg(debug_assertions)]
#[test]
fn debug_environment_overrides_select_isolated_storage() {
    let _data_restore = RestoredEnv::capture("OCTOPUS_DATA_DIR");
    let _service_restore = RestoredEnv::capture("OCTOPUS_CREDENTIAL_SERVICE");
    let isolated = tempfile::tempdir().unwrap().path().join("isolated-data");
    env::set_var("OCTOPUS_DATA_DIR", &isolated);
    env::set_var(
        "OCTOPUS_CREDENTIAL_SERVICE",
        "com.ywanbing.octopus.translation.test",
    );

    assert_eq!(
        octopus_lib::db::repository::debug_data_dir_override(),
        Some(isolated)
    );
    assert_eq!(
        octopus_lib::settings::credentials::debug_credential_service(),
        "com.ywanbing.octopus.translation.test"
    );
}

#[tokio::test]
#[ignore = "destructively resets only an explicitly named isolated UI fixture directory"]
async fn reset_and_seed_ui_fixture_is_safe_and_deterministic() {
    let directory = fixture_directory().expect(
        "set OCTOPUS_UI_FIXTURE_DIR to an existing directory named exactly octopus-ui-fixture",
    );
    let sentinel = directory.join("keep-me.txt");
    let nested = directory.join("keep-directory");
    fs::write(&sentinel, b"must survive fixture reset").unwrap();
    fs::create_dir(&nested).unwrap_or_else(|error| {
        if error.kind() != io::ErrorKind::AlreadyExists {
            panic!("failed to create nested safety sentinel: {error}");
        }
    });
    fs::write(
        nested.join("nested.txt"),
        b"must not be recursively deleted",
    )
    .unwrap();

    for pass in 1..=2 {
        create_stale_whitelisted_files(&directory);
        reset_fixture_directory(&directory).unwrap();
        assert_cleanup_was_surgical(&directory, &sentinel, &nested);

        seed_fixture(&directory).await;
        assert_fixture(&directory, pass).await;
    }
}

fn fixture_directory() -> io::Result<PathBuf> {
    let raw = env::var_os(FIXTURE_DIR_ENV).ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("{FIXTURE_DIR_ENV} is required"),
        )
    })?;
    if raw.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("{FIXTURE_DIR_ENV} cannot be empty"),
        ));
    }

    let path = PathBuf::from(raw);
    if path.file_name() != Some(OsStr::new(FIXTURE_DIR_BASENAME)) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("{FIXTURE_DIR_ENV} basename must be exactly {FIXTURE_DIR_BASENAME}"),
        ));
    }
    validate_fixture_root(&path)?;
    Ok(path)
}

fn validate_fixture_root(path: &Path) -> io::Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    if fixture_root_is_linked(&metadata) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!(
                "fixture directory must not be a linked or reparse root: {}",
                path.display()
            ),
        ));
    }
    if !metadata.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            format!("fixture directory does not exist: {}", path.display()),
        ));
    }
    Ok(())
}

#[cfg(unix)]
fn fixture_root_is_linked(metadata: &fs::Metadata) -> bool {
    metadata.file_type().is_symlink()
}

#[cfg(windows)]
fn fixture_root_is_linked(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

fn reset_fixture_directory(directory: &Path) -> io::Result<()> {
    if directory.file_name() != Some(OsStr::new(FIXTURE_DIR_BASENAME)) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("fixture directory basename must be exactly {FIXTURE_DIR_BASENAME}"),
        ));
    }
    validate_fixture_root(directory)?;
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if !is_managed_fixture_file(name) {
            continue;
        }
        let metadata = match fs::symlink_metadata(entry.path()) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        };
        if fixture_root_is_linked(&metadata) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("managed fixture entry must not be linked or reparsed: {name}"),
            ));
        }
        if metadata.is_file() {
            remove_fixture_file(entry.path())?;
        }
    }
    Ok(())
}

fn is_managed_fixture_file(name: &str) -> bool {
    matches!(
        name,
        "octopus.sqlite"
            | "octopus.sqlite-wal"
            | "octopus.sqlite-shm"
            | "downloaded-fixture.bin"
            | "failed-original.bin"
            | "interrupted-fixture.bin"
    ) || is_strict_private_task_file(name)
}

fn is_strict_private_task_file(name: &str) -> bool {
    if is_strict_task_part(name) {
        return true;
    }
    [
        ".octopus-cleanup",
        ".octopus-cleanup-linked",
        ".octopus-cleanup-moved",
        ".octopus-cleanup-moved-quarantined",
        ".octopus-cleanup-quarantined",
        ".octopus-cleanup-rollback",
        ".octopus-cleanup-completed",
        ".octopus-cleanup-quarantine",
    ]
    .into_iter()
    .any(|suffix| name.strip_suffix(suffix).is_some_and(is_strict_task_part))
}

fn is_strict_task_part(name: &str) -> bool {
    let Some(stem) = name
        .strip_prefix('.')
        .and_then(|name| name.strip_suffix(".octopus-part"))
    else {
        return false;
    };
    let Some((file_name, task_id)) = stem.rsplit_once('.') else {
        return false;
    };
    !file_name.is_empty() && uuid::Uuid::parse_str(task_id).is_ok()
}
fn remove_fixture_file(path: PathBuf) -> io::Result<()> {
    for attempt in 0..100 {
        match fs::remove_file(&path) {
            Ok(()) => return Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(_) if attempt < 99 => {
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            Err(error) => return Err(error),
        }
    }
    unreachable!()
}

fn create_stale_whitelisted_files(directory: &Path) {
    let part = format!(".fixture.bin.{INTERRUPTED_TASK_ID}.octopus-part");
    for name in [
        "octopus.sqlite".to_owned(),
        "octopus.sqlite-wal".to_owned(),
        "octopus.sqlite-shm".to_owned(),
        "downloaded-fixture.bin".to_owned(),
        "failed-original.bin".to_owned(),
        "interrupted-fixture.bin".to_owned(),
        part.clone(),
        format!("{part}.octopus-cleanup"),
        format!("{part}.octopus-cleanup-linked"),
        format!("{part}.octopus-cleanup-moved"),
        format!("{part}.octopus-cleanup-moved-quarantined"),
        format!("{part}.octopus-cleanup-quarantined"),
        format!("{part}.octopus-cleanup-rollback"),
        format!("{part}.octopus-cleanup-completed"),
        format!("{part}.octopus-cleanup-quarantine"),
    ] {
        let path = directory.join(name);
        if !path.exists() {
            fs::write(path, b"stale").unwrap();
        }
    }
    fs::write(directory.join("visible.octopus-part"), b"preserve").unwrap();
    fs::write(directory.join(".octopus-part"), b"preserve").unwrap();
    fs::write(directory.join(".fixture.octopus-part.bak"), b"preserve").unwrap();
    fs::write(
        directory.join(".fixture.bin.not-a-uuid.octopus-part"),
        b"preserve",
    )
    .unwrap();
}

fn assert_cleanup_was_surgical(directory: &Path, sentinel: &Path, nested: &Path) {
    let part = format!(".fixture.bin.{INTERRUPTED_TASK_ID}.octopus-part");
    for name in [
        "octopus.sqlite".to_owned(),
        "octopus.sqlite-wal".to_owned(),
        "octopus.sqlite-shm".to_owned(),
        "downloaded-fixture.bin".to_owned(),
        "failed-original.bin".to_owned(),
        "interrupted-fixture.bin".to_owned(),
        part.clone(),
        format!("{part}.octopus-cleanup"),
        format!("{part}.octopus-cleanup-linked"),
        format!("{part}.octopus-cleanup-moved"),
        format!("{part}.octopus-cleanup-moved-quarantined"),
        format!("{part}.octopus-cleanup-quarantined"),
        format!("{part}.octopus-cleanup-rollback"),
        format!("{part}.octopus-cleanup-completed"),
        format!("{part}.octopus-cleanup-quarantine"),
    ] {
        assert!(!directory.join(&name).exists(), "reset retained {name}");
    }
    assert_eq!(fs::read(sentinel).unwrap(), b"must survive fixture reset");
    assert_eq!(
        fs::read(nested.join("nested.txt")).unwrap(),
        b"must not be recursively deleted"
    );
    for name in [
        "visible.octopus-part",
        ".octopus-part",
        ".fixture.octopus-part.bak",
        ".fixture.bin.not-a-uuid.octopus-part",
    ] {
        assert_eq!(fs::read(directory.join(name)).unwrap(), b"preserve");
    }
}

async fn seed_fixture(directory: &Path) {
    let repo = Repository::new_file(directory.join("octopus.sqlite"))
        .await
        .unwrap();
    let group = repo.ensure_default_group().await.unwrap();
    let project = repo
        .add_or_move_project(&group.id, SourceKind::Github, "fixture", "octopus")
        .await
        .unwrap();
    let release_id = repo
        .upsert_release_with_assets(
            &project.id,
            &CanonicalRelease {
                source: SourceKind::Github,
                external_id: "fixture-release-v1.0.0".into(),
                tag_name: "v1.0.0".into(),
                title: Some("Octopus v1.0.0".into()),
                original_body: RELEASE_BODY.into(),
                published_at: Some("2026-07-11T00:00:00Z".into()),
                source_url: Some("http://localhost:18765/releases/v1.0.0".into()),
                author_name: Some("fixture".into()),
                is_draft: false,
                is_prerelease: false,
                metadata_json: "{}".into(),
                assets: vec![CanonicalAsset {
                    external_id: "fixture-asset".into(),
                    name: "fixture.bin".into(),
                    download_url: ASSET_URL.into(),
                    content_type: Some("application/octet-stream".into()),
                    size_bytes: Some(24),
                    download_count: Some(7),
                }],
            },
        )
        .await
        .unwrap();
    assert!(!release_id.is_empty());
    repo.upsert_sync_state(
        "project",
        &project.id,
        "github",
        "ready",
        0,
        Some("2026-07-11T00:00:00Z"),
        None,
        None,
        None,
        None,
        None,
        None,
        Some(200),
    )
    .await
    .unwrap();

    let mut providers = TranslationProviderId::ALL
        .into_iter()
        .map(TranslationProviderRecord::default_for)
        .collect::<Vec<_>>();
    providers
        .iter_mut()
        .find(|provider| provider.provider_id == TranslationProviderId::LibreTranslate)
        .unwrap()
        .endpoint = Some(LOCAL_ENDPOINT.into());
    let download_directory = fs::canonicalize(directory)
        .unwrap()
        .to_string_lossy()
        .into_owned();
    repo.persist_settings(&SettingsRecord {
        proxy_url: None,
        download_directory: Some(download_directory.clone()),
        mirrors: vec![MirrorSetting {
            id: "local-fixture-mirror".into(),
            name: "本地镜像".into(),
            url_template: MIRROR_TEMPLATE.into(),
            enabled: true,
            sort_order: 0,
        }],
        translation_mode: TranslationMode::Provider,
        active_ai_profile_id: None,
        ai_profiles: vec![],
        active_translation_provider: TranslationProviderId::LibreTranslate,
        translation_providers: providers,
    })
    .await
    .unwrap();

    let asset_id = repo.list_releases(&project.id).await.unwrap()[0].assets[0]
        .id
        .clone();
    let fixture_root = PathBuf::from(&download_directory);

    let completed_destination = fixture_root.join("downloaded-fixture.bin");
    let completed_temporary = fixture_root.join(format!(
        ".downloaded-fixture.bin.{COMPLETED_TASK_ID}.octopus-part"
    ));
    repo.insert_download_task_with_id(
        COMPLETED_TASK_ID,
        &NewDownloadTask {
            asset_id: asset_id.clone(),
            project_name: project.display_name.clone(),
            release_tag: "v1.0.0".into(),
            file_name: "downloaded-fixture.bin".into(),
            source_id: "original".into(),
            source_kind: "original".into(),
            source_name: None,
            resolved_url: ASSET_URL.into(),
            destination_path: completed_destination.to_string_lossy().into_owned(),
            temporary_path: completed_temporary.to_string_lossy().into_owned(),
            total_bytes: Some(COMPLETED_PAYLOAD.len() as u64),
        },
    )
    .await
    .unwrap();
    repo.mark_download_started(COMPLETED_TASK_ID, Some(COMPLETED_PAYLOAD.len() as u64))
        .await
        .unwrap();
    repo.update_download_progress(
        COMPLETED_TASK_ID,
        COMPLETED_PAYLOAD.len() as u64,
        Some(COMPLETED_PAYLOAD.len() as u64),
    )
    .await
    .unwrap();
    fs::write(&completed_destination, COMPLETED_PAYLOAD).unwrap();
    repo.update_download_status(COMPLETED_TASK_ID, DownloadStatus::Completed, None)
        .await
        .unwrap();

    let failed_destination = fixture_root.join("failed-original.bin");
    let failed_temporary = fixture_root.join(format!(
        ".failed-original.bin.{FAILED_TASK_ID}.octopus-part"
    ));
    repo.insert_download_task_with_id(
        FAILED_TASK_ID,
        &NewDownloadTask {
            asset_id: asset_id.clone(),
            project_name: project.display_name.clone(),
            release_tag: "v1.0.0".into(),
            file_name: "failed-original.bin".into(),
            source_id: "local-fixture-mirror".into(),
            source_kind: "mirror".into(),
            source_name: Some("本地镜像".into()),
            resolved_url: MIRROR_URL.into(),
            destination_path: failed_destination.to_string_lossy().into_owned(),
            temporary_path: failed_temporary.to_string_lossy().into_owned(),
            total_bytes: Some(24),
        },
    )
    .await
    .unwrap();
    repo.update_download_status(
        FAILED_TASK_ID,
        DownloadStatus::Failed,
        Some(DownloadFailure {
            code: "fixture_http_502".into(),
            message: "fixture mirror returned HTTP 502".into(),
        }),
    )
    .await
    .unwrap();

    let interrupted_destination = fixture_root.join("interrupted-fixture.bin");
    let interrupted_temporary = fixture_root.join(format!(
        ".interrupted-fixture.bin.{INTERRUPTED_TASK_ID}.octopus-part"
    ));
    repo.insert_download_task_with_id(
        INTERRUPTED_TASK_ID,
        &NewDownloadTask {
            asset_id,
            project_name: project.display_name.clone(),
            release_tag: "v1.0.0".into(),
            file_name: "interrupted-fixture.bin".into(),
            source_id: "original".into(),
            source_kind: "original".into(),
            source_name: None,
            resolved_url: ASSET_URL.into(),
            destination_path: interrupted_destination.to_string_lossy().into_owned(),
            temporary_path: interrupted_temporary.to_string_lossy().into_owned(),
            total_bytes: Some(24),
        },
    )
    .await
    .unwrap();
    fs::write(&interrupted_temporary, b"partial!").unwrap();
    repo.mark_download_started(INTERRUPTED_TASK_ID, Some(24))
        .await
        .unwrap();
    repo.update_download_progress(INTERRUPTED_TASK_ID, 8, Some(24))
        .await
        .unwrap();

    let network = NetworkClients::build(&repo.get_settings().await.unwrap()).unwrap();
    let manager = DownloadManager::new(
        repo.clone(),
        Arc::new(RwLock::new(network)),
        Arc::new(SilentNotifier),
        Arc::new(SystemClock::default()),
        Some(fixture_root),
    );
    let recovered = manager.recover_interrupted().await.unwrap();
    assert_eq!(
        recovered
            .iter()
            .map(|task| task.id.as_str())
            .collect::<Vec<_>>(),
        vec![INTERRUPTED_TASK_ID]
    );
    assert!(!interrupted_temporary.exists());
    drop(manager);
    repo.close().await;
}

async fn assert_fixture(directory: &Path, pass: usize) {
    let path = directory.join("octopus.sqlite");
    let repo = Repository::new_file(&path).await.unwrap();
    let groups = repo.list_groups().await.unwrap();
    assert_eq!(groups.len(), 1, "seed pass {pass}");
    assert_eq!(groups[0].projects.len(), 1, "seed pass {pass}");
    let project = &groups[0].projects[0];
    assert_eq!(
        (project.owner.as_str(), project.repo.as_str()),
        ("fixture", "octopus")
    );
    assert_eq!(project.sync_status, "ready");
    assert_eq!(
        project.last_success_at.as_deref(),
        Some("2026-07-11T00:00:00Z")
    );

    let releases = repo.list_releases(&project.id).await.unwrap();
    assert_eq!(releases.len(), 1, "seed pass {pass}");
    let release = &releases[0];
    assert_eq!(release.tag_name, "v1.0.0");
    assert_eq!(release.original_body, RELEASE_BODY);
    assert_eq!(release.assets.len(), 1);
    assert_eq!(release.assets[0].name, "fixture.bin");
    assert_eq!(
        repo.load_asset_download_snapshot(&release.assets[0].id)
            .await
            .unwrap()
            .original_url,
        ASSET_URL
    );
    assert_eq!(release.translation.status, "blocked");
    assert_eq!(
        release.translation.blocked_reason.as_deref(),
        Some("provider_unconfigured")
    );

    let settings = repo.get_settings().await.unwrap();
    assert_eq!(
        settings.active_translation_provider,
        TranslationProviderId::LibreTranslate
    );
    assert_eq!(settings.mirrors.len(), 1);
    assert_eq!(settings.mirrors[0].name, "本地镜像");
    assert_eq!(settings.mirrors[0].url_template, MIRROR_TEMPLATE);
    assert!(settings.mirrors[0].enabled);
    let expected_directory = fs::canonicalize(directory).unwrap();
    assert_eq!(
        settings.download_directory.as_deref().map(Path::new),
        Some(expected_directory.as_path())
    );

    let tasks = repo.list_download_tasks().await.unwrap();
    assert_eq!(tasks.len(), 3, "seed pass {pass}");

    let completed = tasks
        .iter()
        .find(|task| task.id == COMPLETED_TASK_ID)
        .unwrap();
    assert_eq!(completed.status, DownloadStatus::Completed);
    assert_eq!(completed.source_id, "original");
    assert_eq!(completed.source_kind, "original");
    assert_eq!(completed.source_name, None);
    assert_eq!(completed.resolved_url, ASSET_URL);
    assert_eq!(completed.bytes_written, 24);
    assert_eq!(completed.total_bytes, Some(24));
    assert_eq!(
        fs::read(&completed.destination_path).unwrap(),
        COMPLETED_PAYLOAD
    );

    let failed = tasks.iter().find(|task| task.id == FAILED_TASK_ID).unwrap();
    assert_eq!(failed.status, DownloadStatus::Failed);
    assert_eq!(failed.source_id, "local-fixture-mirror");
    assert_eq!(failed.source_kind, "mirror");
    assert_eq!(failed.source_name.as_deref(), Some("本地镜像"));
    assert_eq!(failed.resolved_url, MIRROR_URL);
    assert_eq!(failed.error_code.as_deref(), Some("fixture_http_502"));
    assert_eq!(
        failed.error_message.as_deref(),
        Some("fixture mirror returned HTTP 502")
    );

    let interrupted = tasks
        .iter()
        .find(|task| task.id == INTERRUPTED_TASK_ID)
        .unwrap();
    assert_eq!(interrupted.status, DownloadStatus::Interrupted);
    assert_eq!(interrupted.bytes_written, 8);
    assert_eq!(interrupted.total_bytes, Some(24));
    assert!(!Path::new(&interrupted.temporary_path).exists());
    assert_eq!(settings.mirrors[0].sort_order, 0);
    let libre = settings
        .translation_providers
        .iter()
        .find(|provider| provider.provider_id == TranslationProviderId::LibreTranslate)
        .unwrap();
    assert_eq!(libre.endpoint.as_deref(), Some(LOCAL_ENDPOINT));
    repo.close().await;

    let options = SqliteConnectOptions::new().filename(&path).read_only(true);
    let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
    for (table, expected) in [
        ("groups", 1_i64),
        ("projects", 1),
        ("releases", 1),
        ("release_assets", 1),
        ("translations", 1),
        ("sync_state", 1),
        ("app_settings", 1),
        ("download_mirrors", 1),
        ("translation_provider_settings", 4),
        ("download_tasks", 3),
    ] {
        let count: i64 = sqlx::query(&format!("SELECT COUNT(*) AS count FROM {table}"))
            .fetch_one(&mut connection)
            .await
            .unwrap()
            .get("count");
        assert_eq!(count, expected, "seed pass {pass}: table {table}");
    }
    connection.close().await.unwrap();
}
