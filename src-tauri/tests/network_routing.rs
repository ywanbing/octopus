use async_trait::async_trait;
use httpmock::prelude::*;
use octopus_lib::db::repository::Repository;
use octopus_lib::providers::github::GitHubProvider;
use octopus_lib::providers::ReleaseProvider;
use octopus_lib::runtime::RuntimeServices;
use octopus_lib::settings::credentials::{CredentialError, CredentialKey, CredentialStore};
use octopus_lib::settings::{
    save_network_settings, AiHeaderRecord, AiProfileRecord, MirrorSetting,
    SaveNetworkSettingsRequest, TranslationMode,
};
use octopus_lib::translation::provider::{TranslationError, TranslationRequest};
use std::collections::HashMap;
use std::ffi::OsString;
use std::sync::Arc;
use tokio::sync::{Mutex, RwLock};

static NETWORK_ENV_LOCK: Mutex<()> = Mutex::const_new(());

struct EnvironmentRestore {
    previous: Vec<(&'static str, Option<OsString>)>,
}

impl EnvironmentRestore {
    fn with_ambient_proxy(proxy_url: &str) -> Self {
        let mut previous = Vec::new();
        for key in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"] {
            previous.push((key, std::env::var_os(key)));
            // SAFETY: every test in this integration binary holds NETWORK_ENV_LOCK,
            // so no test reads or writes process proxy variables concurrently.
            unsafe { std::env::set_var(key, proxy_url) };
        }
        for key in ["NO_PROXY", "no_proxy"] {
            previous.push((key, std::env::var_os(key)));
            // SAFETY: serialized by NETWORK_ENV_LOCK as above.
            unsafe { std::env::remove_var(key) };
        }
        Self { previous }
    }
}

impl Drop for EnvironmentRestore {
    fn drop(&mut self) {
        for (key, value) in self.previous.drain(..) {
            // SAFETY: this guard is dropped before NETWORK_ENV_LOCK is released.
            unsafe {
                match value {
                    Some(value) => std::env::set_var(key, value),
                    None => std::env::remove_var(key),
                }
            }
        }
    }
}

#[derive(Default)]
struct EmptyCredentialStore;

#[async_trait]
impl CredentialStore for EmptyCredentialStore {
    async fn get(&self, _key: &CredentialKey) -> Result<Option<String>, CredentialError> {
        Ok(None)
    }

    async fn set(&self, _key: &CredentialKey, _value: &str) -> Result<(), CredentialError> {
        Ok(())
    }

    async fn delete(&self, _key: &CredentialKey) -> Result<(), CredentialError> {
        Ok(())
    }
}

#[tokio::test]
async fn configured_proxy_routes_canonical_and_provider_requests_but_never_mirror_requests() {
    let _network_env = NETWORK_ENV_LOCK.lock().await;
    let origin = MockServer::start_async().await;
    let proxy = MockServer::start_async().await;
    let canonical_at_origin = origin
        .mock_async(|when, then| {
            when.method(GET).path("/canonical");
            then.status(200).body("origin canonical");
        })
        .await;
    let canonical_at_proxy = proxy
        .mock_async(|when, then| {
            when.method(GET).path("/canonical");
            then.status(200).body("proxied canonical");
        })
        .await;
    let provider_at_origin = origin
        .mock_async(|when, then| {
            when.method(GET).path("/repos/octopus/release/releases");
            then.status(200).json_body_obj(&serde_json::json!([]));
        })
        .await;
    let provider_at_proxy = proxy
        .mock_async(|when, then| {
            when.method(GET).path("/repos/octopus/release/releases");
            then.status(200).json_body_obj(&serde_json::json!([{
                "id": 1,
                "tag_name": "v1.0.0",
                "draft": false,
                "prerelease": false,
                "assets": []
            }]));
        })
        .await;
    let mirror_at_origin = origin
        .mock_async(|when, then| {
            when.method(GET).path("/asset.zip");
            then.status(200).body("direct mirror");
        })
        .await;
    let mirror_at_proxy = proxy
        .mock_async(|when, then| {
            when.method(GET).path("/asset.zip");
            then.status(502).body("mirror must not use proxy");
        })
        .await;

    let mut settings = octopus_lib::settings::SettingsRecord::default();
    settings.proxy_url = Some(proxy.base_url());
    settings.mirrors = vec![mirror("mirror", &format!("{}/{{url}}", origin.base_url()))];
    let runtime = RuntimeServices::for_tests(&settings).unwrap();

    let canonical_body = runtime
        .network()
        .canonical
        .get(format!("{}/canonical", origin.base_url()))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    let provider = GitHubProvider::new(runtime.network().canonical.clone(), origin.base_url());
    let fetched = provider.fetch_releases("octopus", "release").await.unwrap();
    let mirror_body = runtime.network().mirrors[0]
        .client
        .get(format!("{}/asset.zip", origin.base_url()))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();

    assert_eq!(canonical_body, "proxied canonical");
    assert_eq!(fetched.releases[0].tag_name, "v1.0.0");
    assert_eq!(mirror_body, "direct mirror");
    canonical_at_proxy.assert_hits_async(1).await;
    provider_at_proxy.assert_hits_async(1).await;
    mirror_at_origin.assert_hits_async(1).await;
    canonical_at_origin.assert_hits_async(0).await;
    provider_at_origin.assert_hits_async(0).await;
    mirror_at_proxy.assert_hits_async(0).await;
}

#[tokio::test]
async fn production_ai_client_does_not_redirect_custom_credentials_to_another_origin() {
    let source = MockServer::start_async().await;
    let target = MockServer::start_async().await;
    let redirected = target
        .mock_async(|when, then| {
            when.method(POST)
                .path("/capture")
                .header("x-workspace", "workspace-secret");
            then.status(200).json_body_obj(&serde_json::json!({
                "choices": [{ "message": { "content": "leaked" } }]
            }));
        })
        .await;
    let redirect = source
        .mock_async(|when, then| {
            when.method(POST).path("/v1/chat/completions");
            then.status(307)
                .header("location", format!("{}/capture", target.base_url()));
        })
        .await;
    let profile_id = "ai-profile";
    let header_id = "workspace-header";
    let mut settings = octopus_lib::settings::SettingsRecord::default();
    settings.translation_mode = TranslationMode::Ai;
    settings.active_ai_profile_id = Some(profile_id.into());
    settings.ai_profiles = vec![AiProfileRecord {
        id: profile_id.into(),
        name: "Workspace AI".into(),
        base_url: format!("{}/v1", source.base_url()),
        model: "gpt-4.1-mini".into(),
        headers: vec![AiHeaderRecord {
            id: header_id.into(),
            name: "X-Workspace".into(),
        }],
    }];
    let credentials = HashMap::from([(
        CredentialKey::AiHeaderValue {
            profile_id: profile_id.into(),
            header_id: header_id.into(),
        },
        "workspace-secret".into(),
    )]);
    let runtime = RuntimeServices::build(&settings, credentials).unwrap();

    let error = runtime
        .translations()
        .active_provider()
        .translate(TranslationRequest {
            target_language: "zh-CN",
            title: None,
            body: "Release body",
        })
        .await
        .unwrap_err();

    assert_eq!(error, TranslationError::Http { status: 307 });
    redirect.assert_hits_async(1).await;
    redirected.assert_hits_async(0).await;
}

#[tokio::test]
async fn production_ai_client_uses_the_configured_canonical_proxy() {
    let _network_env = NETWORK_ENV_LOCK.lock().await;
    let origin = MockServer::start_async().await;
    let proxy = MockServer::start_async().await;
    let direct = origin
        .mock_async(|when, then| {
            when.method(POST).path("/v1/chat/completions");
            then.status(500);
        })
        .await;
    let proxied = proxy
        .mock_async(|when, then| {
            when.method(POST).path("/v1/chat/completions");
            then.status(200).json_body_obj(&serde_json::json!({
                "choices": [{ "message": { "content": "proxied translation" } }]
            }));
        })
        .await;
    let profile_id = "ai-profile";
    let mut settings = octopus_lib::settings::SettingsRecord::default();
    settings.proxy_url = Some(proxy.base_url());
    settings.translation_mode = TranslationMode::Ai;
    settings.active_ai_profile_id = Some(profile_id.into());
    settings.ai_profiles = vec![AiProfileRecord {
        id: profile_id.into(),
        name: "Workspace AI".into(),
        base_url: format!("{}/v1", origin.base_url()),
        model: "gpt-4.1-mini".into(),
        headers: vec![],
    }];
    let runtime = RuntimeServices::build(&settings, HashMap::new()).unwrap();

    let result = runtime
        .translations()
        .active_provider()
        .translate(TranslationRequest {
            target_language: "zh-CN",
            title: None,
            body: "Release body",
        })
        .await
        .unwrap();

    assert_eq!(result.translated_body, "proxied translation");
    proxied.assert_hits_async(1).await;
    direct.assert_hits_async(0).await;
}

#[tokio::test]
async fn blank_proxy_saved_at_runtime_hot_swap_restores_direct_routing() {
    let _network_env = NETWORK_ENV_LOCK.lock().await;
    let origin = MockServer::start_async().await;
    let proxy = MockServer::start_async().await;
    let _environment = EnvironmentRestore::with_ambient_proxy(&proxy.base_url());
    let direct = origin
        .mock_async(|when, then| {
            when.method(GET).path("/direct");
            then.status(200).body("direct");
        })
        .await;
    let proxied = proxy
        .mock_async(|when, then| {
            when.method(GET).path("/direct");
            then.status(502).body("still proxied");
        })
        .await;
    let (repo, runtime, store, save_lock) = harness(Some(&proxy.base_url())).await;

    save_network_settings(
        &repo,
        &runtime,
        &store,
        &save_lock,
        request(Some("  \t ")),
    )
    .await
    .unwrap();
    let body = runtime
        .read()
        .await
        .network()
        .canonical
        .get(format!("{}/direct", origin.base_url()))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();

    assert_eq!(body, "direct");
    assert_eq!(runtime.read().await.routing_snapshot().0, None);
    direct.assert_hits_async(1).await;
    proxied.assert_hits_async(0).await;
}

#[tokio::test]
async fn valid_save_hot_swaps_the_canonical_client_to_the_new_proxy() {
    let _network_env = NETWORK_ENV_LOCK.lock().await;
    let origin = MockServer::start_async().await;
    let proxy = MockServer::start_async().await;
    let direct = origin
        .mock_async(|when, then| {
            when.method(GET).path("/after-save");
            then.status(500).body("old direct runtime");
        })
        .await;
    let proxied = proxy
        .mock_async(|when, then| {
            when.method(GET).path("/after-save");
            then.status(200).body("new proxy runtime");
        })
        .await;
    let (repo, runtime, store, save_lock) = harness(None).await;

    save_network_settings(
        &repo,
        &runtime,
        &store,
        &save_lock,
        request(Some(&proxy.base_url())),
    )
    .await
    .unwrap();
    let body = runtime
        .read()
        .await
        .network()
        .canonical
        .get(format!("{}/after-save", origin.base_url()))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();

    assert_eq!(body, "new proxy runtime");
    proxied.assert_hits_async(1).await;
    direct.assert_hits_async(0).await;
}

#[tokio::test]
async fn rejected_proxy_settings_leave_the_previous_runtime_and_persisted_settings_active() {
    let _network_env = NETWORK_ENV_LOCK.lock().await;
    let proxy = MockServer::start_async().await;
    let origin = MockServer::start_async().await;
    let still_old_proxy = proxy
        .mock_async(|when, then| {
            when.method(GET).path("/after-rejection");
            then.status(200).body("old proxy runtime");
        })
        .await;
    let direct = origin
        .mock_async(|when, then| {
            when.method(GET).path("/after-rejection");
            then.status(500).body("runtime was replaced");
        })
        .await;

    let mut accepted = Vec::new();
    for (case, invalid_proxy) in [
        ("ftp scheme", "ftp://proxy.example:21"),
        ("file scheme", "file:///tmp/proxy.sock"),
        ("username userinfo", "http://alice@proxy.example:8080"),
        ("password userinfo", "http://alice:secret@proxy.example:8080"),
        ("unbuildable proxy", "http://[::1"),
    ] {
        let (repo, runtime, store, save_lock) = harness(Some(&proxy.base_url())).await;
        match save_network_settings(
            &repo,
            &runtime,
            &store,
            &save_lock,
            request(Some(invalid_proxy)),
        )
        .await
        {
            Ok(_) => {
                accepted.push(case);
                continue;
            }
            Err(_) => {}
        }
        assert_eq!(repo.get_settings().await.unwrap().proxy_url.as_deref(), Some(proxy.base_url().as_str()), "{case}");
        assert_eq!(runtime.read().await.routing_snapshot().0.as_deref(), Some(proxy.base_url().as_str()), "{case}");

        let body = runtime
            .read()
            .await
            .network()
            .canonical
            .get(format!("{}/after-rejection", origin.base_url()))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert_eq!(body, "old proxy runtime", "{case}");
    }

    assert!(accepted.is_empty(), "invalid proxies were accepted: {}", accepted.join(", "));

    still_old_proxy.assert_hits_async(5).await;
    direct.assert_hits_async(0).await;
}

#[test]
fn routing_snapshot_reports_the_mode_aware_active_translation_id_as_a_string() {
    let mut provider_settings = octopus_lib::settings::SettingsRecord::default();
    provider_settings.active_translation_provider =
        octopus_lib::settings::TranslationProviderId::Google;
    let provider_runtime = RuntimeServices::for_tests(&provider_settings).unwrap();

    assert_eq!(provider_runtime.routing_snapshot().2, "google");

    let profile_id = "018f4a86-7d2b-7a0f-9c93-5d1cf7bda001";
    let mut ai_settings = octopus_lib::settings::SettingsRecord::default();
    ai_settings.translation_mode = TranslationMode::Ai;
    ai_settings.active_ai_profile_id = Some(profile_id.into());
    ai_settings.ai_profiles = vec![AiProfileRecord {
        id: profile_id.into(),
        name: "Workspace AI".into(),
        base_url: "https://ai.example.test/v1".into(),
        model: "gpt-4.1-mini".into(),
        headers: vec![],
    }];
    let ai_runtime = RuntimeServices::for_tests(&ai_settings).unwrap();

    assert_eq!(ai_runtime.routing_snapshot().2, profile_id);
}

async fn harness(
    proxy_url: Option<&str>,
) -> (
    Repository,
    Arc<RwLock<RuntimeServices>>,
    Arc<EmptyCredentialStore>,
    Arc<Mutex<()>>,
) {
    let repo = Repository::new_in_memory().await.unwrap();
    let mut settings = octopus_lib::settings::SettingsRecord::default();
    settings.proxy_url = proxy_url.map(str::to_owned);
    repo.persist_settings(&settings).await.unwrap();
    let runtime = Arc::new(RwLock::new(RuntimeServices::for_tests(&settings).unwrap()));
    (
        repo,
        runtime,
        Arc::new(EmptyCredentialStore),
        Arc::new(Mutex::new(())),
    )
}

fn request(proxy_url: Option<&str>) -> SaveNetworkSettingsRequest {
    SaveNetworkSettingsRequest {
        proxy_url: proxy_url.map(str::to_owned),
    }
}

fn mirror(id: &str, url_template: &str) -> MirrorSetting {
    MirrorSetting {
        id: id.to_owned(),
        name: "Direct mirror".to_owned(),
        url_template: url_template.to_owned(),
        enabled: true,
        sort_order: 0,
    }
}
