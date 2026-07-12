use async_trait::async_trait;
use httpmock::prelude::*;
use octopus_lib::db::repository::Repository;
use octopus_lib::providers::github::GitHubProvider;
use octopus_lib::providers::ReleaseProvider;
use octopus_lib::runtime::RuntimeServices;
use octopus_lib::settings::credentials::{CredentialError, CredentialStore};
use octopus_lib::settings::{
    save_settings, MirrorSetting, SaveSettingsRequest, TranslationProviderId,
    TranslationProviderInput,
};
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
    async fn get(
        &self,
        _provider_id: TranslationProviderId,
    ) -> Result<Option<String>, CredentialError> {
        Ok(None)
    }

    async fn set(
        &self,
        _provider_id: TranslationProviderId,
        _credential: &str,
    ) -> Result<(), CredentialError> {
        Ok(())
    }

    async fn delete(&self, _provider_id: TranslationProviderId) -> Result<(), CredentialError> {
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

    save_settings(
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

    save_settings(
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
        match save_settings(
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
    repo.save_settings(&settings).await.unwrap();
    let runtime = Arc::new(RwLock::new(RuntimeServices::for_tests(&settings).unwrap()));
    (
        repo,
        runtime,
        Arc::new(EmptyCredentialStore),
        Arc::new(Mutex::new(())),
    )
}

fn request(proxy_url: Option<&str>) -> SaveSettingsRequest {
    SaveSettingsRequest {
        proxy_url: proxy_url.map(str::to_owned),
        mirrors: Vec::new(),
        active_translation_provider: TranslationProviderId::LibreTranslate,
        translation_providers: TranslationProviderId::ALL
            .into_iter()
            .map(|provider_id| TranslationProviderInput {
                provider_id,
                endpoint: (provider_id == TranslationProviderId::LibreTranslate)
                    .then(|| "https://libretranslate.com".to_owned()),
                app_id: None,
                project_id: None,
                region: None,
                credential: None,
                clear_credential: false,
            })
            .collect(),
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
