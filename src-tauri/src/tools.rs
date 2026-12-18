use crate::network::{bounded_body, client_builder, BodyError};
use crate::providers::{github, SourceKind};
use crate::settings::{self, credentials::{CredentialKey, CredentialStore}, AiTranslationTestError};
use crate::translation::provider::TranslationError;
use crate::{AppState, CommandError};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{header, Response, Url};
use std::time::{Duration, Instant};
use tauri::State;

const USER_AGENT: &str = "octopus-release-tracker";
const AVATAR_LIMIT: usize = 1024 * 1024;
const LOOKUP_TIMEOUT: Duration = Duration::from_secs(12);
const MIRROR_SAMPLE: &str = "https://github.com/cli/cli/releases/download/v2.65.0/gh_2.65.0_checksums.txt";

fn invalid_request() -> CommandError {
    CommandError::new("invalid_request", "Invalid request")
}

fn timeout() -> CommandError {
    CommandError::new("timeout", "Request timed out")
}

// Do not include transport errors, URLs or remote error bodies in IPC responses.
async fn send(request: reqwest::RequestBuilder) -> Result<Response, CommandError> {
    let response = request.send().await.map_err(|error| {
        if error.is_timeout() { timeout() } else { CommandError::new("network", "Connection failed") }
    })?;
    if !response.status().is_success() {
        return Err(CommandError::new("http", format!("HTTP {}", response.status().as_u16())));
    }
    Ok(response)
}

fn invalid_avatar() -> CommandError {
    CommandError::new("invalid_avatar", "Unsupported or oversized owner avatar")
}

fn avatar_error(error: BodyError) -> CommandError {
    match error {
        BodyError::Timeout => timeout(),
        BodyError::Invalid => invalid_avatar(),
    }
}

fn owner_url(source: SourceKind, owner: &str) -> Result<Url, CommandError> {
    let owner = owner.trim();
    if matches!(owner, "" | "." | "..") || owner.len() > 255 || owner.contains(['/', '\\'])
        || owner.chars().any(char::is_control)
    {
        return Err(invalid_request());
    }
    let base = match source {
        SourceKind::Github => github::API_BASE,
        SourceKind::Gitee => "https://gitee.com/api/v5",
    };
    let mut url = Url::parse(base).map_err(|_| invalid_request())?;
    url.path_segments_mut().map_err(|_| invalid_request())?.pop_if_empty().extend(["users", owner]);
    Ok(url)
}

fn image_url(source: SourceKind, value: &str) -> Result<Url, CommandError> {
    let mut url = Url::parse(value).map_err(|_| invalid_avatar())?;
    let host = url.host_str().ok_or_else(invalid_avatar)?;
    let allowed = match source {
        SourceKind::Github => host == "avatars.githubusercontent.com",
        SourceKind::Gitee => matches!(host, "gitee.com" | "portrait.gitee.com" | "foruda.gitee.com"),
    };
    if !allowed || url.scheme() != "https" || url.port().is_some()
        || !url.username().is_empty() || url.password().is_some()
    {
        return Err(invalid_avatar());
    }
    if source == SourceKind::Github {
        url.query_pairs_mut().append_pair("s", "96");
    }
    Ok(url)
}

async fn image_data(response: Response) -> Result<String, CommandError> {
    let mime = response.headers().get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .ok_or_else(invalid_avatar)?.trim().to_ascii_lowercase();
    let bytes = bounded_body(response, AVATAR_LIMIT).await.map_err(avatar_error)?;
    let valid = match mime.as_str() {
        "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
        "image/gif" => bytes.starts_with(b"GIF89a") || bytes.starts_with(b"GIF87a"),
        "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        _ => false,
    };
    if !valid {
        return Err(invalid_avatar());
    }
    let mut data = format!("data:{mime};base64,");
    STANDARD.encode_string(bytes, &mut data);
    Ok(data)
}

#[derive(serde::Deserialize)]
struct Owner {
    avatar_url: String,
}

#[tauri::command]
pub async fn owner_avatar(
    source: String,
    owner: String,
    state: State<'_, AppState>,
) -> Result<String, CommandError> {
    let source = SourceKind::try_from(source.as_str()).map_err(|_| invalid_request())?;
    let api = owner_url(source, &owner)?;
    let client = state.runtime.read().await.network().canonical_no_redirect();
    tokio::time::timeout(LOOKUP_TIMEOUT, async {
        let lookup = match source {
            SourceKind::Github => github::api_request(&client, api, state.credential_store.as_ref()).await,
            SourceKind::Gitee => client.get(api).header(header::USER_AGENT, USER_AGENT).header(header::ACCEPT, "application/json"),
        };
        let metadata = bounded_body(send(lookup).await?, 64 * 1024).await.map_err(avatar_error)?;
        let owner: Owner = serde_json::from_slice(&metadata).map_err(|_| invalid_avatar())?;
        // A fresh, unauthenticated request, even if the metadata lookup used a token.
        let image = client.get(image_url(source, &owner.avatar_url)?).header(header::USER_AGENT, USER_AGENT);
        image_data(send(image).await?).await
    }).await.map_err(|_| timeout())?
}

#[tauri::command]
pub async fn probe_connection(
    target: String,
    proxy_url: Option<String>,
    template: Option<String>,
) -> Result<u64, CommandError> {
    let (proxy, destination) = match target.as_str() {
        "github" => (proxy_url.as_deref(), github::API_BASE.to_owned()),
        "gitee" => (proxy_url.as_deref(), "https://gitee.com/".to_owned()),
        "mirror" => {
            let template = template.as_deref().ok_or_else(invalid_request)?.trim();
            if template.matches("{url}").count() != 1 {
                return Err(invalid_request());
            }
            (None, template.replace("{url}", MIRROR_SAMPLE))
        }
        _ => return Err(invalid_request()),
    };
    let url = Url::parse(&destination).map_err(|_| invalid_request())?;
    if !matches!(url.scheme(), "http" | "https") || !url.has_host() || !url.username().is_empty()
        || url.password().is_some() || url.fragment().is_some()
    {
        return Err(invalid_request());
    }
    let client = client_builder(proxy).map_err(|_| invalid_request())?
        .timeout(LOOKUP_TIMEOUT).referer(false).build().map_err(|_| invalid_request())?;
    // No credentials on draft routes. Time to response headers, not a full asset download.
    let started = Instant::now();
    send(client.get(url).header(header::USER_AGENT, USER_AGENT)).await?;
    Ok(started.elapsed().as_millis() as u64)
}

#[tauri::command]
pub async fn list_ai_models(
    request: settings::TestAiTranslationRequest,
    state: State<'_, AppState>,
) -> Result<Vec<String>, CommandError> {
    settings::list_ai_models(
        &state.repo, &state.runtime, &state.credential_store, &state.settings_save_lock, request,
    ).await.map_err(Into::into)
}

#[tauri::command]
pub async fn summarize_release(
    release_id: String,
    state: State<'_, AppState>,
) -> Result<String, CommandError> {
    let provider = state.runtime.read().await.translations().ai_provider().map_err(|error| {
        match error {
            TranslationError::Unconfigured => CommandError::new("ai_unconfigured", "Configure an AI profile for summaries"),
            other => AiTranslationTestError::from(other).into(),
        }
    })?;
    let release = state.repo.load_translation_job(&release_id, "zh-CN").await?;
    if release.body.trim().is_empty() {
        return Err(CommandError::new("empty_release", "Release notes are empty"));
    }
    provider.summarize(&release.body).await.map_err(|error| AiTranslationTestError::from(error).into())
}

async fn token_status(store: &dyn CredentialStore, value: Option<&str>) -> Result<bool, CommandError> {
    let key = CredentialKey::GithubToken;
    let result = match value {
        None => store.get(&key).await.map(|token| token.is_some_and(|s| !s.is_empty())),
        Some("") => store.delete(&key).await.map(|_| false),
        Some(value) => {
            let token = value.trim();
            if token.is_empty() || token.len() > 1024 || !token.bytes().all(|b| b.is_ascii_graphic()) {
                return Err(invalid_request());
            }
            store.set(&key, token).await.map(|_| true)
        }
    };
    result.map_err(|_| settings::SettingsError::CredentialStoreUnavailable.into())
}

#[tauri::command]
pub async fn github_token(value: Option<String>, state: State<'_, AppState>) -> Result<bool, CommandError> {
    let _guard = state.settings_command_lock.lock().await;
    token_status(state.credential_store.as_ref(), value.as_deref()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::credentials::CredentialError;
    use httpmock::prelude::*;
    use std::sync::Mutex;

    #[derive(Default)]
    struct TokenStore(Mutex<Option<String>>);

    #[async_trait::async_trait]
    impl CredentialStore for TokenStore {
        async fn get(&self, key: &CredentialKey) -> Result<Option<String>, CredentialError> {
            assert_eq!(key, &CredentialKey::GithubToken);
            Ok(self.0.lock().unwrap().clone())
        }
        async fn set(&self, key: &CredentialKey, value: &str) -> Result<(), CredentialError> {
            assert_eq!(key, &CredentialKey::GithubToken);
            *self.0.lock().unwrap() = Some(value.into());
            Ok(())
        }
        async fn delete(&self, key: &CredentialKey) -> Result<(), CredentialError> {
            assert_eq!(key, &CredentialKey::GithubToken);
            *self.0.lock().unwrap() = None;
            Ok(())
        }
    }

    #[tokio::test]
    async fn github_token_status_does_not_leak_and_auth_is_exact_origin_only() {
        let store = TokenStore::default();
        assert!(!token_status(&store, None).await.unwrap());
        assert!(token_status(&store, Some(" token-abc ")).await.unwrap());
        assert!(token_status(&store, None).await.unwrap());
        let error = token_status(&store, Some("token-abc\r\nX-Test: 1")).await.unwrap_err();
        assert!(!error.message.contains("token-abc"));
        let client = reqwest::Client::new();
        for (url, expected) in [
            ("https://api.github.com/repos/example/test/releases", Some("Bearer token-abc")),
            ("http://api.github.com", None),
            ("https://api.github.com:8443", None),
            ("https://api.github.com.example.com", None),
            ("https://avatars.githubusercontent.com", None),
            ("https://gitee.com", None),
        ] {
            let request = github::api_request(&client, Url::parse(url).unwrap(), &store).await.build().unwrap();
            assert_eq!(request.headers().get(header::AUTHORIZATION).map(|v| v.to_str().unwrap()), expected);
            assert!(!format!("{request:?}").contains("token-abc"));
        }
        assert!(!token_status(&store, Some("")).await.unwrap());
        assert!(!token_status(&store, None).await.unwrap());
    }

    #[test]
    fn owner_and_avatar_urls_are_scoped_to_the_selected_source() {
        let url = owner_url(SourceKind::Github, "octo cat").unwrap();
        assert_eq!(url.as_str(), "https://api.github.com/users/octo%20cat");
        assert!(owner_url(SourceKind::Gitee, "../repos").is_err());
        for url in ["file:///tmp/image", "https://127.0.0.1", "https://avatars.githubusercontent.com.example.org", "https://user@avatars.githubusercontent.com", "https://gitee.com"] {
            assert!(image_url(SourceKind::Github, url).is_err());
        }
        assert!(image_url(SourceKind::Gitee, "https://portrait.gitee.com/example.png").is_ok());
    }

    #[tokio::test]
    async fn avatar_rejects_active_content_wrong_signatures_and_oversize() {
        let server = MockServer::start_async().await;
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        for (path, mime, bytes) in [
            ("/png", "image/png; charset=binary", b"\x89PNG\r\n\x1a\n".to_vec()),
            ("/html", "image/png", b"<html>".to_vec()),
            ("/svg", "image/svg+xml", b"<svg/>".to_vec()),
            ("/large", "image/jpeg", vec![255; AVATAR_LIMIT + 1]),
        ] {
            server.mock_async(|when, then| {
                when.method(GET).path(path);
                then.status(200).header("content-type", mime).body(bytes);
            }).await;
            let response = client.get(server.url(path)).send().await.unwrap();
            let data = image_data(response).await;
            if path == "/png" {
                assert_eq!(data.unwrap(), "data:image/png;base64,iVBORw0KGgo=");
            } else {
                assert_eq!(data.unwrap_err().code, "invalid_avatar");
            }
        }
    }

    #[tokio::test]
    async fn probe_substitutes_once_bypasses_proxy_and_sanitizes_errors() {
        let server = MockServer::start_async().await;
        let hit = server.mock_async(|when, then| {
            when.method(GET).query_param("url", MIRROR_SAMPLE);
            then.status(200);
        }).await;
        probe_connection("mirror".into(), Some("not a proxy".into()), Some(server.url("/?url={url}"))).await.unwrap();
        hit.assert_hits_async(1).await;
        for template in ["https://example.org", "https://example.org/{url}/{url}", "file:///{url}", "https://user:secret@example.org/{url}"] {
            let error = probe_connection("mirror".into(), None, Some(template.into())).await.unwrap_err();
            assert_eq!(error.code, "invalid_request");
            assert!(!error.message.contains("secret"));
        }
        let error = probe_connection("github".into(), Some("http://user:secret@localhost".into()), None).await.unwrap_err();
        assert_eq!(error.code, "invalid_request");
        assert!(!error.message.contains("secret"));
    }
}
