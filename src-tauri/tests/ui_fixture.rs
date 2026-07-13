#![cfg(debug_assertions)]

use octopus_lib::db::repository::Repository;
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

const FIXTURE_DIR_ENV: &str = "OCTOPUS_UI_FIXTURE_DIR";
const FIXTURE_DIR_BASENAME: &str = "octopus-ui-fixture";
const RELEASE_BODY: &str = "### Fixed\n- deterministic release notes";
const LOCAL_ENDPOINT: &str = "http://127.0.0.1:18765";
const ASSET_URL: &str = "http://127.0.0.1:18765/original/fixture.bin";
const MIRROR_TEMPLATE: &str = "http://127.0.0.1:18765/mirror/{url}";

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
        (Some(parent.path().join("octopus-ui-fixture-copy")), "inexact basename"),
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
        if matches!(error.kind(), io::ErrorKind::PermissionDenied | io::ErrorKind::Unsupported) {
            return;
        }
        panic!("failed to create fixture-root link: {error}");
    }
    env::set_var(FIXTURE_DIR_ENV, &linked_root);

    assert!(fixture_directory().is_err(), "accepted a linked fixture root");
    assert_eq!(fs::read(sentinel).unwrap(), b"real user data");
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
    fs::write(nested.join("nested.txt"), b"must not be recursively deleted").unwrap();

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
            format!("fixture directory must not be a linked or reparse root: {}", path.display()),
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
    debug_assert_eq!(
        directory.file_name(),
        Some(OsStr::new(FIXTURE_DIR_BASENAME))
    );
    validate_fixture_root(directory)?;
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        if !entry.file_type()?.is_file() {
            continue;
        }
        let name = entry.file_name();
        let private_part = name
            .to_str()
            .is_some_and(|name| name.starts_with('.') && name.len() > ".octopus-part".len() && name.ends_with(".octopus-part"));
        let whitelisted = matches!(
            name.to_str(),
            Some(
                "octopus.sqlite"
                    | "octopus.sqlite-wal"
                    | "octopus.sqlite-shm"
                    | "downloaded-fixture.bin"
                    | "failed-original.bin"
            )
        );
        if whitelisted || private_part {
            remove_fixture_file(entry.path())?;
        }
    }
    Ok(())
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
    for name in [
        "octopus.sqlite",
        "octopus.sqlite-wal",
        "octopus.sqlite-shm",
        "downloaded-fixture.bin",
        "failed-original.bin",
        ".fixture.bin.123.octopus-part",
    ] {
        let path = directory.join(name);
        if !path.exists() {
            fs::write(path, b"stale").unwrap();
        }
    }
    fs::write(directory.join("visible.octopus-part"), b"preserve").unwrap();
    fs::write(directory.join(".octopus-part"), b"preserve").unwrap();
    fs::write(directory.join(".fixture.octopus-part.bak"), b"preserve").unwrap();
}

fn assert_cleanup_was_surgical(directory: &Path, sentinel: &Path, nested: &Path) {
    for name in [
        "octopus.sqlite",
        "octopus.sqlite-wal",
        "octopus.sqlite-shm",
        "downloaded-fixture.bin",
        "failed-original.bin",
        ".fixture.bin.123.octopus-part",
    ] {
        assert!(!directory.join(name).exists(), "reset retained {name}");
    }
    assert_eq!(fs::read(sentinel).unwrap(), b"must survive fixture reset");
    assert_eq!(
        fs::read(nested.join("nested.txt")).unwrap(),
        b"must not be recursively deleted"
    );
    assert_eq!(
        fs::read(directory.join("visible.octopus-part")).unwrap(),
        b"preserve"
    );
    assert_eq!(
        fs::read(directory.join(".octopus-part")).unwrap(),
        b"preserve"
    );
    assert_eq!(
        fs::read(directory.join(".fixture.octopus-part.bak")).unwrap(),
        b"preserve"
    );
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
    repo.persist_settings(&SettingsRecord {
        proxy_url: None,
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
    repo.close().await;
}

async fn assert_fixture(directory: &Path, pass: usize) {
    let path = directory.join("octopus.sqlite");
    let repo = Repository::new_file(&path).await.unwrap();
    let groups = repo.list_groups().await.unwrap();
    assert_eq!(groups.len(), 1, "seed pass {pass}");
    assert_eq!(groups[0].projects.len(), 1, "seed pass {pass}");
    let project = &groups[0].projects[0];
    assert_eq!((project.owner.as_str(), project.repo.as_str()), ("fixture", "octopus"));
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
        repo.load_asset_download(&release.assets[0].id)
            .await
            .unwrap()
            .url,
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
