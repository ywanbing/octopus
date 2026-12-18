use httpmock::prelude::*;
use octopus_lib::db::repository::Repository;
use octopus_lib::downloads::{
    create_download_task, download_asset, resolve_download, DownloadError, DownloadRoute,
    DownloadSourceKind,
};
use octopus_lib::network::NetworkClients;
use octopus_lib::providers::{CanonicalAsset, CanonicalRelease, SourceKind};
use octopus_lib::settings::{MirrorSetting, SettingsRecord};
use std::fs;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
#[cfg(windows)]
use std::process::Command;
use std::sync::mpsc;
use std::thread;

async fn insert_asset_fixture(
    repo: &Repository,
    source: SourceKind,
    download_url: String,
    digest: Option<&str>,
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
        metadata_json: digest.map_or_else(|| "{}".into(), |value| {
            serde_json::json!({"assetDigests": {"asset-external": value}}).to_string()
        }),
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
    let asset_id = insert_asset_fixture(&repo, source, download_url, None).await;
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

fn mirror(id: &str, name: &str, template: String, enabled: bool, sort_order: i64) -> MirrorSetting {
    MirrorSetting { id: id.into(), name: name.into(), url_template: template, enabled, sort_order }
}

fn code(error: &DownloadError) -> &str { error.code() }

fn entries(path: &Path) -> Vec<PathBuf> {
    let mut values: Vec<_> = fs::read_dir(path).unwrap().map(|entry| entry.unwrap().path()).collect();
    values.sort();
    values
}

#[test]
fn desktop_capability_grants_directory_selection_and_only_web_url_opening() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities/default.json");
    let contents = fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("missing desktop capability {}: {error}", path.display()));
    let capability: serde_json::Value = serde_json::from_str(&contents).unwrap();

    assert_eq!(capability["windows"], serde_json::json!(["main"]));
    let permissions = capability["permissions"].as_array().unwrap();
    let opener = permissions.iter().find(|item| item["identifier"] == "opener:allow-open-url").unwrap();
    assert_eq!(opener["allow"], serde_json::json!([{"url":"https://*"},{"url":"http://*"}]));
    for grant in ["dialog:allow-open", "core:window:allow-destroy", "core:window:allow-hide", "notification:default"] {
        assert!(permissions.iter().any(|item| item == grant), "missing {grant}");
    }
    assert!(permissions.iter().all(|permission| {
        let identifier = permission.as_str().or_else(|| permission["identifier"].as_str()).unwrap_or_default();
        !identifier.starts_with("shell:")
            && (!identifier.starts_with("opener:") || identifier == "opener:allow-open-url")
    }));

    let manifest = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml")).unwrap();
    assert!(manifest.contains("tauri-plugin-opener"));
    assert!(!manifest.contains("tauri-plugin-shell"));
    let package = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../package.json")).unwrap();
    assert!(package.contains("@tauri-apps/plugin-opener"));
    assert!(!package.contains("@tauri-apps/plugin-shell"));
    let builder = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("src/lib.rs")).unwrap();
    assert!(builder.contains("tauri_plugin_opener::init()"));
    assert!(!builder.contains("tauri_plugin_shell"));
}

#[tokio::test]
async fn release_asset_dto_includes_copy_url_and_orders_original_before_enabled_mirrors() {
    let (repo, _, asset_id) = release_fixture(
        "https://canonical.invalid/octopus.bin".into(),
        vec![
            mirror("early", "Early mirror", "https://early.invalid/{url}".into(), true, 10),
            mirror("disabled", "Disabled mirror", "https://disabled.invalid/{url}".into(), false, 0),
            mirror("late", "Late mirror", "https://late.invalid/{url}".into(), true, 20),
        ],
    ).await;
    let release_id = repo.list_releases(&repo.list_groups().await.unwrap()[0].projects[0].id).await.unwrap()[0].id.clone();

    let asset = repo.get_release(&release_id).await.unwrap().assets.into_iter().find(|asset| asset.id == asset_id).unwrap();
    let json = serde_json::to_value(&asset).unwrap();

    assert_eq!(json["downloadUrl"], "https://canonical.invalid/octopus.bin");
    assert_eq!(json["downloadSources"], serde_json::json!([
        {"id":"original", "kind":"original", "name":null},
        {"id":"early", "kind":"mirror", "name":"Early mirror"},
        {"id":"late", "kind":"mirror", "name":"Late mirror"}
    ]));
}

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
        .latest_release_id
        .clone()
        .unwrap();
    let gitee_release_id = gitee_repo.list_groups().await.unwrap()[0].projects[0]
        .latest_release_id
        .clone()
        .unwrap();
    let github_asset = github_repo
        .get_release(&github_release_id)
        .await
        .unwrap()
        .assets
        .into_iter()
        .find(|asset| asset.id == github_asset_id)
        .unwrap();
    let gitee_asset = gitee_repo
        .get_release(&gitee_release_id)
        .await
        .unwrap()
        .assets
        .into_iter()
        .find(|asset| asset.id == gitee_asset_id)
        .unwrap();

    assert_eq!(
        github_asset
            .download_sources
            .into_iter()
            .map(|source| source.id)
            .collect::<Vec<_>>(),
        vec!["original", "mirror"]
    );
    assert_eq!(
        gitee_asset
            .download_sources
            .into_iter()
            .map(|source| source.id)
            .collect::<Vec<_>>(),
        vec!["original"]
    );
}

#[tokio::test]
async fn builtin_github_accelerator_resolves_default_template_without_proxy() {
    let repo = Repository::new_in_memory().await.unwrap();
    let canonical = "https://github.com/octocat/octopus/releases/download/v1/octopus.bin";
    let asset_id = insert_asset_fixture(&repo, SourceKind::Github, canonical.into(), None).await;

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

    let resolve_error = resolve_download(&repo, &asset_id, "mirror")
        .await
        .unwrap_err();
    let task_error = create_download_task(&repo, &asset_id, "mirror")
        .await
        .unwrap_err();

    assert_eq!(code(&resolve_error), "invalid_download_source");
    assert_eq!(code(&task_error), "invalid_download_source");
    assert!(repo.list_download_tasks().await.unwrap().is_empty());
    assert!(entries(temp.path()).is_empty());
}

#[tokio::test]
async fn resolve_original_returns_complete_snapshot_and_canonical_route() {
    let canonical = "https://downloads.example.test/releases/octopus.bin";
    let (repo, _, asset_id) = release_fixture(canonical.into(), vec![]).await;

    let resolved = resolve_download(&repo, &asset_id, "original").await.unwrap();

    assert_eq!(resolved.asset_id, asset_id);
    assert_eq!(resolved.project_name, "octocat/octopus");
    assert_eq!(resolved.release_tag, "v1.0.0");
    assert_eq!(resolved.file_name, "octopus.bin");
    assert_eq!(resolved.source_id, "original");
    assert_eq!(resolved.source_kind, DownloadSourceKind::Original);
    assert_eq!(resolved.source_name, None);
    assert_eq!(resolved.resolved_url.as_str(), canonical);
    assert_eq!(resolved.route, DownloadRoute::Canonical);
}

#[tokio::test]
async fn resolve_enabled_mirror_replaces_all_placeholders_and_uses_no_proxy_route() {
    let canonical = "https://downloads.example.test/releases/a%2Fb?q=x%2Fy";
    let template = "https://mirror.example/raw/{url}/again/{url}";
    let (repo, _, asset_id) = release_fixture(
        canonical.into(),
        vec![mirror("raw", "Raw Mirror", template.into(), true, 0)],
    )
    .await;

    let resolved = resolve_download(&repo, &asset_id, "raw").await.unwrap();

    assert_eq!(resolved.source_id, "raw");
    assert_eq!(resolved.source_kind, DownloadSourceKind::Mirror);
    assert_eq!(resolved.source_name.as_deref(), Some("Raw Mirror"));
    assert_eq!(
        resolved.resolved_url.as_str(),
        format!("https://mirror.example/raw/{canonical}/again/{canonical}")
    );
    assert_eq!(resolved.route, DownloadRoute::NoProxy);
}

#[tokio::test]
async fn resolve_rejects_missing_asset_and_missing_or_disabled_mirror() {
    let (repo, _, asset_id) = release_fixture(
        "https://downloads.example.test/asset".into(),
        vec![mirror(
            "disabled",
            "Disabled",
            "https://mirror.example/{url}".into(),
            false,
            0,
        )],
    )
    .await;

    let missing_asset = resolve_download(&repo, "missing", "original").await.unwrap_err();
    let missing_mirror = resolve_download(&repo, &asset_id, "missing").await.unwrap_err();
    let disabled_mirror = resolve_download(&repo, &asset_id, "disabled").await.unwrap_err();

    assert_eq!(code(&missing_asset), "asset_not_found");
    assert_eq!(code(&missing_mirror), "mirror_not_found");
    assert_eq!(code(&disabled_mirror), "mirror_not_found");
}

#[tokio::test]
async fn mirror_template_replaces_every_raw_url_placeholder_without_encoding() {
    let (base_url, request_target) = capturing_server(b"mirror bytes".to_vec());
    let canonical = "https://downloads.example.test/releases/a%2Fb?q=x%2Fy";
    let expected_target = format!("/raw/{canonical}/again/{canonical}");
    let template = format!("{base_url}/raw/{{url}}/again/{{url}}");
    let (repo, clients, asset_id) = release_fixture(canonical.into(), vec![mirror("raw", "Raw", template, true, 0)]).await;
    let temp = tempfile::tempdir().unwrap();
    let destination = temp.path().join("asset.bin");

    let result = download_asset(&repo, &clients, &asset_id, "raw", &destination).await.unwrap();

    assert_eq!(fs::read(&destination).unwrap(), b"mirror bytes");
    assert_eq!(result.bytes_written, 12);
    assert_eq!(request_target.await.unwrap(), expected_target);
}

#[tokio::test]
async fn original_uses_configured_proxy_while_mirror_is_direct_and_never_falls_back() {
    let origin = MockServer::start_async().await;
    let proxy = MockServer::start_async().await;
    let original_at_origin = origin.mock_async(|when, then| { when.method(GET).path("/asset"); then.status(200).body("origin"); }).await;
    let original_at_proxy = proxy.mock_async(|when, then| { when.method(GET).path("/asset"); then.status(200).body("proxy"); }).await;
    let mirror_at_origin = origin.mock_async(|when, then| { when.method(GET).path("/mirror"); then.status(503).body("mirror unavailable"); }).await;
    let mirror_at_proxy = proxy.mock_async(|when, then| { when.method(GET).path("/mirror"); then.status(200).body("wrong proxied mirror"); }).await;
    let mut settings = SettingsRecord::default();
    settings.proxy_url = Some(proxy.base_url());
    settings.mirrors = vec![mirror("direct", "Direct", format!("{}/mirror?url={{url}}", origin.base_url()), true, 0)];
    let (repo, _, asset_id) = release_fixture(format!("{}/asset", origin.base_url()), settings.mirrors.clone()).await;
    let clients = NetworkClients::build(&settings).unwrap();
    let temp = tempfile::tempdir().unwrap();

    download_asset(&repo, &clients, &asset_id, "original", temp.path().join("original.bin")).await.unwrap();
    let error = download_asset(&repo, &clients, &asset_id, "direct", temp.path().join("mirror.bin")).await.unwrap_err();

    assert_eq!(fs::read(temp.path().join("original.bin")).unwrap(), b"proxy");
    assert_eq!(code(&error), "download_failed");
    original_at_proxy.assert_hits_async(1).await;
    original_at_origin.assert_hits_async(0).await;
    mirror_at_origin.assert_hits_async(1).await;
    mirror_at_proxy.assert_hits_async(0).await;
}

#[tokio::test]
async fn unknown_asset_and_source_return_stable_codes_without_creating_files() {
    let server = MockServer::start_async().await;
    let (repo, clients, asset_id) = release_fixture(format!("{}/asset", server.base_url()), vec![]).await;
    let temp = tempfile::tempdir().unwrap();

    let missing_asset = download_asset(&repo, &clients, "missing", "original", temp.path().join("a.bin")).await.unwrap_err();
    let missing_source = download_asset(&repo, &clients, &asset_id, "missing", temp.path().join("b.bin")).await.unwrap_err();

    assert_eq!(code(&missing_asset), "asset_not_found");
    assert_eq!(code(&missing_source), "mirror_not_found");
    assert!(entries(temp.path()).is_empty());
}

#[tokio::test]
async fn http_failure_removes_only_its_own_part_file() {
    let server = MockServer::start_async().await;
    server.mock_async(|when, then| { when.method(GET).path("/broken"); then.status(502).body("partial-looking error"); }).await;
    let (repo, clients, asset_id) = release_fixture(format!("{}/broken", server.base_url()), vec![]).await;
    let temp = tempfile::tempdir().unwrap();
    let unrelated = temp.path().join("keep.part");
    fs::write(&unrelated, b"another download").unwrap();

    let error = download_asset(&repo, &clients, &asset_id, "original", temp.path().join("target.bin")).await.unwrap_err();

    assert_eq!(code(&error), "download_failed");
    assert_eq!(fs::read(&unrelated).unwrap(), b"another download");
    assert_eq!(entries(temp.path()), vec![unrelated]);
}

#[tokio::test]
async fn successful_download_reports_exact_path_bytes_and_file_contents() {
    let server = MockServer::start_async().await;
    let payload = b"\0octopus\xffbinary\r\n";
    server.mock_async(|when, then| { when.method(GET).path("/binary"); then.status(200).body(payload.as_slice()); }).await;
    let (repo, clients, asset_id) = release_fixture(format!("{}/binary", server.base_url()), vec![]).await;
    let temp = tempfile::tempdir().unwrap();
    let destination = temp.path().join("下载.bin");

    let result = download_asset(&repo, &clients, &asset_id, "original", &destination).await.unwrap();

    assert_eq!(Path::new(&result.path), destination);
    assert_eq!(result.bytes_written, payload.len() as u64);
    assert_eq!(fs::read(&destination).unwrap(), payload);
    assert_eq!(entries(temp.path()), vec![destination]);
}

#[tokio::test]
async fn direct_download_checks_published_digest_even_on_a_mirror() {
    let server = MockServer::start_async().await;
    server.mock_async(|when, then| {
        when.method(GET).path("/asset");
        then.status(200).body("abc");
    }).await;
    server.mock_async(|when, then| {
        when.method(GET).path("/mirror");
        then.status(200).body("abd");
    }).await;
    let repo = Repository::new_in_memory().await.unwrap();
    let asset_id = insert_asset_fixture(
        &repo,
        SourceKind::Github,
        format!("{}/asset", server.base_url()),
        Some("sha256:BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD"),
    ).await;
    let mut settings = SettingsRecord::default();
    settings.mirrors = vec![mirror("direct", "Direct", format!("{}/mirror?url={{url}}", server.base_url()), true, 0)];
    repo.persist_settings(&settings).await.unwrap();
    let clients = NetworkClients::build(&settings).unwrap();
    let directory = tempfile::tempdir().unwrap();
    let destination = directory.path().join("target.bin");

    let error = download_asset(&repo, &clients, &asset_id, "direct", &destination).await.unwrap_err();
    assert_eq!(error.code(), "digest_mismatch");
    assert!(entries(directory.path()).is_empty());

    download_asset(&repo, &clients, &asset_id, "original", &destination).await.unwrap();
    assert_eq!(fs::read(&destination).unwrap(), b"abc");
    assert_eq!(entries(directory.path()), vec![destination]);
}

#[tokio::test]
async fn malformed_published_digest_does_not_silently_disable_verification() {
    let repo = Repository::new_in_memory().await.unwrap();
    let asset_id = insert_asset_fixture(
        &repo, SourceKind::Github, "https://example.test/asset".into(), Some("sha256:bad"),
    ).await;
    assert_eq!(resolve_download(&repo, &asset_id, "original").await.unwrap_err().code(), "invalid_digest");
}

#[tokio::test]
async fn streams_large_chunked_response_without_truncation() {
    let payload: Vec<u8> = (0..(5 * 1024 * 1024 + 137)).map(|index| (index % 251) as u8).collect();
    let (url, first_chunk_written, release) = pausing_chunked_server(payload.clone());
    let (repo, clients, asset_id) = release_fixture(url, vec![]).await;
    let temp = tempfile::tempdir().unwrap();
    let destination = temp.path().join("large.bin");
    let task = tokio::spawn(async move { download_asset(&repo, &clients, &asset_id, "original", &destination).await });
    first_chunk_written.await.unwrap();
    release.send(()).unwrap();
    let result = task.await.unwrap().unwrap();

    assert_eq!(result.bytes_written, payload.len() as u64);
    assert_eq!(fs::read(&result.path).unwrap(), payload);
}

#[cfg(windows)]
#[tokio::test]
async fn existing_unwritable_directory_fails_before_http_request() {
    let server = MockServer::start_async().await;
    let hit = server
        .mock_async(|when, then| {
            when.method(GET).path("/blocked");
            then.status(200).body("must not be requested");
        })
        .await;
    let (repo, clients, asset_id) =
        release_fixture(format!("{}/blocked", server.base_url()), vec![]).await;
    let directory = tempfile::tempdir().unwrap();
    let denied = WindowsWriteDeniedDirectory::new(directory.path());

    let error = download_asset(
        &repo,
        &clients,
        &asset_id,
        "original",
        directory.path().join("asset.bin"),
    )
    .await
    .unwrap_err();

    denied.restore();
    assert_eq!(code(&error), "download_failed");
    hit.assert_hits_async(0).await;
    assert!(entries(directory.path()).is_empty());
}

#[tokio::test]
async fn existing_destination_is_unchanged_and_returns_destination_exists() {
    let server = MockServer::start_async().await;
    let hit = server.mock_async(|when, then| { when.method(GET).path("/new"); then.status(200).body("new bytes"); }).await;
    let (repo, clients, asset_id) = release_fixture(format!("{}/new", server.base_url()), vec![]).await;
    let temp = tempfile::tempdir().unwrap();
    let destination = temp.path().join("asset.bin");
    fs::write(&destination, b"valuable existing bytes").unwrap();

    let error = download_asset(&repo, &clients, &asset_id, "original", &destination).await.unwrap_err();

    assert_eq!(code(&error), "destination_exists");
    assert_eq!(fs::read(&destination).unwrap(), b"valuable existing bytes");
    hit.assert_hits_async(0).await;
}

#[tokio::test]
async fn concurrent_same_target_downloads_never_corrupt_target_or_delete_the_other_part() {
    let payload = vec![0x5a; 256 * 1024];
    let server = MockServer::start_async().await;
    server.mock_async(|when, then| { when.method(GET).path("/race"); then.status(200).body(payload.clone()); }).await;
    let (repo, clients, asset_id) = release_fixture(format!("{}/race", server.base_url()), vec![]).await;
    let temp = tempfile::tempdir().unwrap();
    let destination = temp.path().join("asset.bin");

    let first = download_asset(&repo, &clients, &asset_id, "original", &destination);
    let second = download_asset(&repo, &clients, &asset_id, "original", &destination);
    let (a, b) = tokio::join!(first, second);

    assert_eq!([a.is_ok(), b.is_ok()].into_iter().filter(|ok| *ok).count(), 1);
    let error = if let Err(error) = a { error } else { b.unwrap_err() };
    assert_eq!(code(&error), "destination_exists");
    assert_eq!(fs::read(&destination).unwrap(), payload);
    assert_eq!(entries(temp.path()), vec![destination]);
}

#[tokio::test]
async fn destination_created_before_eof_wins_persist_noclobber_race() {
    let payload = b"streamed download loses race".to_vec();
    let (url, first_chunk_written, release_eof) = pausing_chunked_server(payload);
    let (repo, clients, asset_id) = release_fixture(url, vec![]).await;
    let temp = tempfile::tempdir().unwrap();
    let destination = temp.path().join("asset.bin");
    let raced_destination = destination.clone();
    let task = tokio::spawn(async move { download_asset(&repo, &clients, &asset_id, "original", &raced_destination).await });

    first_chunk_written.await.unwrap();
    fs::write(&destination, b"racer file must survive").unwrap();
    release_eof.send(()).unwrap();
    let error = task.await.unwrap().unwrap_err();

    assert_eq!(code(&error), "destination_exists");
    assert_eq!(fs::read(&destination).unwrap(), b"racer file must survive");
    assert_eq!(entries(temp.path()), vec![destination]);
}

fn pausing_chunked_server(payload: Vec<u8>) -> (String, tokio::sync::oneshot::Receiver<()>, mpsc::Sender<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let (release_tx, release_rx) = mpsc::channel();
    let (ready_tx, ready_rx) = tokio::sync::oneshot::channel();
    thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        read_request(&mut socket);
        let midpoint = payload.len() / 2;
        socket.write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n").unwrap();
        write!(socket, "{:x}\r\n", midpoint).unwrap();
        socket.write_all(&payload[..midpoint]).unwrap();
        socket.write_all(b"\r\n").unwrap();
        socket.flush().unwrap();
        ready_tx.send(()).unwrap();
        release_rx.recv().unwrap();
        write!(socket, "{:x}\r\n", payload.len() - midpoint).unwrap();
        socket.write_all(&payload[midpoint..]).unwrap();
        socket.write_all(b"\r\n0\r\n\r\n").unwrap();
    });
    (format!("http://{address}/chunked"), ready_rx, release_tx)
}
fn capturing_server(payload: Vec<u8>) -> (String, tokio::sync::oneshot::Receiver<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let (target_tx, target_rx) = tokio::sync::oneshot::channel();
    thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        let request = read_request(&mut socket);
        let first_line = request.lines().next().unwrap();
        let target = first_line.split_whitespace().nth(1).unwrap().to_owned();
        target_tx.send(target).unwrap();
        write!(socket, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", payload.len()).unwrap();
        socket.write_all(&payload).unwrap();
    });
    (format!("http://{address}"), target_rx)
}

#[cfg(windows)]
struct WindowsWriteDeniedDirectory {
    path: PathBuf,
    restored: bool,
}

#[cfg(windows)]
impl WindowsWriteDeniedDirectory {
    fn new(path: &Path) -> Self {
        let output = Command::new("icacls")
            .arg(path)
            .args(["/deny", "*S-1-1-0:(W)", "/Q"])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "icacls deny failed: {}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        Self { path: path.to_owned(), restored: false }
    }

    fn restore(mut self) {
        let output = Command::new("icacls")
            .arg(&self.path)
            .args(["/remove:d", "*S-1-1-0", "/Q"])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "icacls restore failed: {}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        self.restored = true;
    }
}

#[cfg(windows)]
impl Drop for WindowsWriteDeniedDirectory {
    fn drop(&mut self) {
        if !self.restored {
            let _ = Command::new("icacls")
                .arg(&self.path)
                .args(["/remove:d", "*S-1-1-0", "/Q"])
                .output();
        }
    }
}

fn read_request(socket: &mut std::net::TcpStream) -> String {
    let mut request = Vec::new();
    let mut buffer = [0_u8; 1024];
    while !request.windows(4).any(|window| window == b"\r\n\r\n") {
        let count = socket.read(&mut buffer).unwrap();
        if count == 0 { break; }
        request.extend_from_slice(&buffer[..count]);
    }
    String::from_utf8(request).unwrap()
}
