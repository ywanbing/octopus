use httpmock::prelude::*;
use octopus_lib::translation::provider::{
    BaiduTranslationProvider, GoogleTranslationProvider, LibreTranslateProvider,
    MicrosoftTranslationProvider, OpenAiTranslationProvider, TranslationError,
    TranslationProvider, TranslationRequest, OPENAI_TRANSLATION_SYSTEM_PROMPT,
};
use serde_json::json;
use std::time::Duration;

const REQUEST: TranslationRequest<'static> = TranslationRequest {
    target_language: "zh-CN",
    title: Some("Octopus 2.4.1"),
    body: "Release body with café and 東京",
};

#[tokio::test]
async fn openai_sends_chat_completion_with_bearer_and_custom_headers() {
    let server = MockServer::start_async().await;
    let request = server.mock_async(|when, then| {
        when.method(POST)
            .path("/v1/chat/completions")
            .header("authorization", "Bearer secret")
            .header("x-workspace", "octopus")
            .json_body(json!({
                "model": "gpt-4.1-mini",
                "stream": false,
                "messages": [
                    { "role": "system", "content": OPENAI_TRANSLATION_SYSTEM_PROMPT },
                    { "role": "user", "content": "Release body with café and 東京" }
                ]
            }));
        then.status(200).json_body(json!({
            "choices": [{ "message": { "content": "包含咖啡和东京的版本正文" } }]
        }));
    }).await;
    let provider = OpenAiTranslationProvider::new(
        reqwest::Client::new(), server.base_url() + "/v1/", "gpt-4.1-mini".into(),
        Some("secret".into()), vec![("X-Workspace".into(), "octopus".into())],
    ).unwrap();

    let result = provider.translate(REQUEST).await.unwrap();

    assert_eq!(result.translated_body, "包含咖啡和东京的版本正文");
    request.assert_hits_async(1).await;
}

#[tokio::test]
async fn openai_removes_multiple_trailing_slashes_before_appending_the_request_path() {
    let server = MockServer::start_async().await;
    let request = server.mock_async(|when, then| {
        when.method(POST).path("/v1/chat/completions");
        then.status(200).json_body(json!({
            "choices": [{ "message": { "content": "translated" } }]
        }));
    }).await;
    let provider = OpenAiTranslationProvider::new(
        reqwest::Client::new(),
        server.base_url() + "/v1///",
        "gpt-4.1-mini".into(),
        None,
        vec![],
    ).unwrap();

    let result = provider.translate(REQUEST).await.unwrap();

    assert_eq!(result.translated_body, "translated");
    request.assert_hits_async(1).await;
}

#[test]
fn openai_rejects_invalid_base_urls_at_construction() {
    for base_url in [
        "not a URL",
        "ftp://ai.example.test/v1",
        "https://user@ai.example.test/v1",
        "https://user:secret@ai.example.test/v1",
        "https://ai.example.test/v1?workspace=octopus",
        "https://ai.example.test/v1#chat",
    ] {
        let error = OpenAiTranslationProvider::new(
            reqwest::Client::new(),
            base_url.into(),
            "gpt-4.1-mini".into(),
            None,
            vec![],
        )
        .err()
        .expect("invalid base URL must fail during provider construction");

        assert_eq!(error, TranslationError::InvalidRequest, "{base_url}");
    }
}

#[tokio::test]
async fn openai_custom_authorization_overrides_bearer_auth() {
    let server = MockServer::start_async().await;
    let unexpected_bearer = server.mock_async(|when, then| {
        when.method(POST)
            .path("/chat/completions")
            .header("authorization", "Bearer secret");
        then.status(500);
    }).await;
    let request = server.mock_async(|when, then| {
        when.method(POST)
            .path("/chat/completions")
            .header("authorization", "Token workspace-secret");
        then.status(200).json_body(json!({
            "choices": [{ "message": { "content": "自定义认证译文" } }]
        }));
    }).await;
    let provider = OpenAiTranslationProvider::new(
        reqwest::Client::new(), server.base_url(), "gpt-4.1-mini".into(),
        Some("secret".into()),
        vec![("Authorization".into(), "Token workspace-secret".into())],
    ).unwrap();

    let result = provider.translate(REQUEST).await.unwrap();

    assert_eq!(result.translated_body, "自定义认证译文");
    request.assert_hits_async(1).await;
    unexpected_bearer.assert_hits_async(0).await;
}

#[tokio::test]
async fn openai_maps_401_to_authentication() {
    let (error, hits) = openai_error(401, None).await;

    assert!(matches!(error, TranslationError::Authentication));
    assert_eq!(hits, 1);
}

#[tokio::test]
async fn openai_maps_404_to_not_found() {
    let (error, hits) = openai_error(404, None).await;

    assert!(matches!(error, TranslationError::NotFound));
    assert_eq!(hits, 1);
}

#[tokio::test]
async fn openai_maps_429_to_rate_limited() {
    let (error, hits) = openai_error(429, Some("41")).await;

    assert!(matches!(error, TranslationError::RateLimited { retry_after_seconds: Some(41) }));
    assert_eq!(hits, 1);
}

#[tokio::test]
async fn openai_maps_non_timeout_transport_failures_to_network() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let server = std::thread::spawn(move || {
        use std::io::{Read, Write};

        let (mut stream, _) = listener.accept().unwrap();
        let mut client_hello = [0_u8; 1024];
        let _ = stream.read(&mut client_hello);
        let _ = stream.write_all(b"HTTP/1.1 400 Bad Request\r\ncontent-length: 0\r\n\r\n");
    });
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(1))
        .build()
        .unwrap();
    let provider = OpenAiTranslationProvider::new(
        client,
        format!("https://{address}"),
        "gpt-4.1-mini".into(),
        None,
        vec![],
    ).unwrap();

    let error = provider.translate(REQUEST).await.unwrap_err();
    server.join().unwrap();

    assert_eq!(error, TranslationError::Network);
}


#[tokio::test]
async fn openai_preserves_other_http_statuses_for_connection_taxonomy() {
    for status in [400_u16, 418, 500] {
        let (error, hits) = openai_error(status, None).await;

        assert_eq!(error, TranslationError::Http { status });
        assert_eq!(hits, 1);
    }
}

#[tokio::test]
async fn openai_maps_request_timeout_to_timeout() {
    let server = MockServer::start_async().await;
    let request = server.mock_async(|when, then| {
        when.method(POST).path("/chat/completions");
        then.status(200)
            .delay(Duration::from_millis(250))
            .json_body(json!({
                "choices": [{ "message": { "content": "too late" } }]
            }));
    }).await;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(20))
        .build()
        .unwrap();
    let provider = OpenAiTranslationProvider::new(
        client, server.base_url(), "gpt-4.1-mini".into(), None, vec![],
    ).unwrap();

    let error = provider.translate(REQUEST).await.unwrap_err();

    assert!(matches!(error, TranslationError::Timeout));
    request.assert_hits_async(1).await;
}

#[tokio::test]
async fn openai_maps_response_body_timeout_to_timeout() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let server = std::thread::spawn(move || {
        use std::io::{Read, Write};

        let (mut stream, _) = listener.accept().unwrap();
        let mut request = [0_u8; 4096];
        let _ = stream.read(&mut request).unwrap();
        stream.write_all(
            b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 100\r\nconnection: close\r\n\r\n{\"choices\":[",
        ).unwrap();
        stream.flush().unwrap();
        std::thread::sleep(Duration::from_millis(500));
    });
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(100))
        .build()
        .unwrap();
    let provider = OpenAiTranslationProvider::new(
        client,
        format!("http://{address}"),
        "gpt-4.1-mini".into(),
        None,
        vec![],
    ).unwrap();

    let error = provider.translate(REQUEST).await.unwrap_err();
    server.join().unwrap();

    assert!(matches!(error, TranslationError::Timeout));
}

#[tokio::test]
async fn openai_rejects_invalid_json_as_provider_error() {
    let server = MockServer::start_async().await;
    server.mock_async(|when, then| {
        when.method(POST).path("/chat/completions");
        then.status(200)
            .header("content-type", "application/json")
            .body("not valid JSON");
    }).await;
    let provider = OpenAiTranslationProvider::new(
        reqwest::Client::new(), server.base_url(), "gpt-4.1-mini".into(), None, vec![],
    ).unwrap();

    let error = provider.translate(REQUEST).await.unwrap_err();

    assert_eq!(error, TranslationError::Provider);
}

#[tokio::test]
async fn openai_rejects_empty_choices_as_provider_error() {
    let server = MockServer::start_async().await;
    server.mock_async(|when, then| {
        when.method(POST).path("/chat/completions");
        then.status(200).json_body(json!({ "choices": [] }));
    }).await;
    let provider = OpenAiTranslationProvider::new(
        reqwest::Client::new(), server.base_url(), "gpt-4.1-mini".into(), None, vec![],
    ).unwrap();

    let error = provider.translate(REQUEST).await.unwrap_err();

    assert!(matches!(error, TranslationError::Provider));
}

#[tokio::test]
async fn openai_rejects_empty_content_as_provider_error() {
    let server = MockServer::start_async().await;
    server.mock_async(|when, then| {
        when.method(POST).path("/chat/completions");
        then.status(200).json_body(json!({
            "choices": [{ "message": { "content": " \n\t " } }]
        }));
    }).await;
    let provider = OpenAiTranslationProvider::new(
        reqwest::Client::new(), server.base_url(), "gpt-4.1-mini".into(), None, vec![],
    ).unwrap();

    let error = provider.translate(REQUEST).await.unwrap_err();

    assert!(matches!(error, TranslationError::Provider));
}

async fn openai_error(status: u16, retry_after: Option<&str>) -> (TranslationError, usize) {
    let server = MockServer::start_async().await;
    let request = server.mock_async(|when, then| {
        when.method(POST).path("/chat/completions");
        let response = then.status(status).json_body(json!({
            "error": { "message": "secret provider response" }
        }));
        if let Some(value) = retry_after { response.header("retry-after", value); }
    }).await;
    let provider = OpenAiTranslationProvider::new(
        reqwest::Client::new(), server.base_url(), "gpt-4.1-mini".into(),
        Some("openai-secret".into()), vec![],
    ).unwrap();

    let error = provider.translate(REQUEST).await.unwrap_err();
    let surfaced = format!("{error:?}");
    for secret in ["openai-secret", REQUEST.body, "secret provider response"] {
        assert!(!surfaced.contains(secret), "OpenAI error leaked {secret} in {surfaced}");
    }
    (error, request.hits_async().await)
}

#[tokio::test]
async fn libre_discovers_zh_and_sends_the_exact_json_contract_with_optional_auth() {
    let server = MockServer::start_async().await;
    let languages = server
        .mock_async(|when, then| {
            when.method(GET).path("/languages");
            then.status(200).json_body(json!([
                { "code": "en", "name": "English", "targets": ["zh", "zh-CN"] },
                { "code": "zh-CN", "name": "Chinese (Simplified)", "targets": ["en"] },
                { "code": "zh", "name": "Chinese", "targets": ["en"] }
            ]));
        })
        .await;
    let translate = server
        .mock_async(|when, then| {
            when.method(POST)
                .path("/translate")
                .header("content-type", "application/json")
                .json_body(json!({
                    "q": "Release body with café and 東京",
                    "source": "auto",
                    "target": "zh",
                    "format": "text",
                    "api_key": "libre-test-key"
                }));
            then.status(200)
                .json_body(json!({ "translatedText": "带有咖啡和东京的版本正文" }));
        })
        .await;
    let provider = LibreTranslateProvider::new(
        reqwest::Client::new(),
        server.base_url(),
        Some("libre-test-key".into()),
    );

    let result = provider.translate(REQUEST).await.unwrap();

    assert_eq!(result.translated_body, "带有咖啡和东京的版本正文");
    languages.assert_hits_async(1).await;
    translate.assert_hits_async(1).await;
}

#[tokio::test]
async fn libre_falls_back_to_zh_cn_when_plain_zh_is_not_advertised() {
    let server = MockServer::start_async().await;
    let languages = server
        .mock_async(|when, then| {
            when.method(GET).path("/languages");
            then.status(200).json_body(json!([
                { "code": "en", "name": "English", "targets": ["zh-CN"] },
                { "code": "zh-CN", "name": "Chinese (Simplified)", "targets": ["en"] }
            ]));
        })
        .await;
    let translate = server
        .mock_async(|when, then| {
            when.method(POST).path("/translate").json_body(json!({
                "q": "Release body with café and 東京",
                "source": "auto",
                "target": "zh-CN",
                "format": "text"
            }));
            then.status(200).json_body(json!({ "translatedText": "简体中文" }));
        })
        .await;
    let provider = LibreTranslateProvider::new(reqwest::Client::new(), server.base_url(), None);

    let result = provider.translate(REQUEST).await.unwrap();

    assert_eq!(result.translated_body, "简体中文");
    languages.assert_hits_async(1).await;
    translate.assert_hits_async(1).await;
}

#[tokio::test]
async fn libre_rejects_an_instance_that_advertises_no_supported_chinese_target() {
    let server = MockServer::start_async().await;
    let languages = server
        .mock_async(|when, then| {
            when.method(GET).path("/languages");
            then.status(200).json_body(json!([
                { "code": "en", "name": "English", "targets": ["de", "fr"] },
                { "code": "de", "name": "German", "targets": ["en"] }
            ]));
        })
        .await;
    let translate = server
        .mock_async(|when, then| {
            when.method(POST).path("/translate");
            then.status(500);
        })
        .await;
    let provider = LibreTranslateProvider::new(reqwest::Client::new(), server.base_url(), None);

    let error = provider.translate(REQUEST).await.unwrap_err();

    assert!(matches!(error, TranslationError::InvalidRequest));
    languages.assert_hits_async(1).await;
    translate.assert_hits_async(0).await;
}

#[tokio::test]
async fn baidu_sends_exact_form_language_and_md5_signature_contract() {
    let server = MockServer::start_async().await;
    let translate = server
        .mock_async(|when, then| {
            when.method(POST)
                .path("/api/trans/vip/translate")
                .header("content-type", "application/x-www-form-urlencoded")
                .x_www_form_urlencoded_tuple("q", "Release body with café and 東京")
                .x_www_form_urlencoded_tuple("from", "auto")
                .x_www_form_urlencoded_tuple("to", "zh")
                .x_www_form_urlencoded_tuple("appid", "baidu-app-id")
                .x_www_form_urlencoded_tuple("salt", "fixed-salt")
                // md5("baidu-app-id" + q + "fixed-salt" + "baidu-secret")
                .x_www_form_urlencoded_tuple("sign", "6015de6e45684677cecda08c04878bab");
            then.status(200).json_body(json!({
                "from": "en",
                "to": "zh",
                "trans_result": [{ "src": "Release body with café and 東京", "dst": "版本正文" }]
            }));
        })
        .await;
    let provider = BaiduTranslationProvider::new(
        reqwest::Client::new(),
        server.base_url(),
        "baidu-app-id".into(),
        "baidu-secret".into(),
        "fixed-salt".into(),
    );

    let result = provider.translate(REQUEST).await.unwrap();

    assert_eq!(result.translated_body, "版本正文");
    translate.assert_hits_async(1).await;
}

#[tokio::test]
async fn google_sends_exact_v3_location_path_query_language_and_no_api_key_header() {
    let server = MockServer::start_async().await;
    let unexpected_key_header = server
        .mock_async(|when, then| {
            when.method(POST)
                .path("/v3/projects/google-project/locations/global:translateText")
                .header_exists("x-goog-api-key");
            then.status(500).json_body(json!({ "error": "API key belongs in the query" }));
        })
        .await;
    let translate = server
        .mock_async(|when, then| {
            when.method(POST)
                .path("/v3/projects/google-project/locations/global:translateText")
                .query_param("key", "google-api-key")
                .header("content-type", "application/json")
                .json_body(json!({
                    "contents": ["Release body with café and 東京"],
                    "targetLanguageCode": "zh-CN",
                    "mimeType": "text/plain"
                }));
            then.status(200).json_body(json!({
                "translations": [{ "translatedText": "Google 译文" }]
            }));
        })
        .await;
    let provider = GoogleTranslationProvider::new(
        reqwest::Client::new(),
        server.base_url(),
        "google-project".into(),
        "google-api-key".into(),
    );

    let result = provider.translate(REQUEST).await.unwrap();

    assert_eq!(result.translated_body, "Google 译文");
    translate.assert_hits_async(1).await;
    unexpected_key_header.assert_hits_async(0).await;
}

#[tokio::test]
async fn microsoft_sends_exact_query_json_language_and_auth_headers() {
    let server = MockServer::start_async().await;
    let translate = server
        .mock_async(|when, then| {
            when.method(POST)
                .path("/translate")
                .query_param("api-version", "3.0")
                .query_param("to", "zh-Hans")
                .header("content-type", "application/json")
                .header("ocp-apim-subscription-key", "microsoft-key")
                .header("ocp-apim-subscription-region", "eastasia")
                .json_body(json!([{ "text": "Release body with café and 東京" }]));
            then.status(200).json_body(json!([{
                "translations": [{ "text": "微软译文", "to": "zh-Hans" }]
            }]));
        })
        .await;
    let provider = MicrosoftTranslationProvider::new(
        reqwest::Client::new(),
        server.base_url(),
        "microsoft-key".into(),
        Some("eastasia".into()),
    );

    let result = provider.translate(REQUEST).await.unwrap();

    assert_eq!(result.translated_body, "微软译文");
    translate.assert_hits_async(1).await;
}

#[tokio::test]
async fn microsoft_omits_the_optional_region_header_when_region_is_blank() {
    let server = MockServer::start_async().await;
    let unexpected_region = server
        .mock_async(|when, then| {
            when.method(POST)
                .path("/translate")
                .header_exists("ocp-apim-subscription-region");
            then.status(500).json_body(json!({ "error": "region header must be omitted" }));
        })
        .await;
    let translate = server
        .mock_async(|when, then| {
            when.method(POST)
                .path("/translate")
                .header("ocp-apim-subscription-key", "microsoft-key");
            then.status(200).json_body(json!([{
                "translations": [{ "text": "无区域译文", "to": "zh-Hans" }]
            }]));
        })
        .await;
    let provider = MicrosoftTranslationProvider::new(
        reqwest::Client::new(),
        server.base_url(),
        "microsoft-key".into(),
        None,
    );

    let result = provider.translate(REQUEST).await.unwrap();

    assert_eq!(result.translated_body, "无区域译文");
    translate.assert_hits_async(1).await;
    unexpected_region.assert_hits_async(0).await;
}

#[tokio::test]
async fn every_provider_preserves_auth_rate_limit_and_other_http_failures_without_retrying() {
    for provider_id in ["libretranslate", "baidu", "google", "microsoft"] {
        for status in [401_u16, 403] {
            let (error, hits) = provider_error(provider_id, status, None).await;
            assert!(matches!(error, TranslationError::Authentication), "{provider_id} status {status}: {error:?}");
            assert_eq!(hits, 1, "{provider_id} authentication failures must not be retried");
        }

        let (error, hits) = provider_error(provider_id, 429, Some("37")).await;
        assert!(matches!(error, TranslationError::RateLimited { retry_after_seconds: Some(37) }), "{provider_id}: {error:?}");
        assert_eq!(hits, 1, "{provider_id} rate limits are surfaced for command scheduling, not retried in the adapter");

        for status in [500_u16, 502, 503, 599] {
            let (error, hits) = provider_error(provider_id, status, None).await;
            assert_eq!(error, TranslationError::Http { status }, "{provider_id} status {status}: {error:?}");
            assert_eq!(hits, 1, "{provider_id} server failures must not be retried automatically");
        }
    }
}

#[tokio::test]
async fn every_provider_preserves_non_authentication_4xx_statuses() {
    for provider_id in ["libretranslate", "baidu", "google", "microsoft"] {
        let (error, hits) = provider_error(provider_id, 422, None).await;
        assert_eq!(error, TranslationError::Http { status: 422 }, "{provider_id}: {error:?}");
        assert_eq!(hits, 1);
    }
}


async fn provider_error(provider_id: &str, status: u16, retry_after: Option<&str>) -> (TranslationError, usize) {
    let server = MockServer::start_async().await;
    if provider_id == "libretranslate" {
        server.mock_async(|when, then| {
            when.method(GET).path("/languages");
            then.status(200).json_body(json!([{ "code": "zh", "name": "Chinese", "targets": ["en"] }]));
        }).await;
    }
    let path = match provider_id {
        "libretranslate" | "microsoft" => "/translate",
        "baidu" => "/api/trans/vip/translate",
        "google" => "/v3/projects/google-project/locations/global:translateText",
        _ => unreachable!(),
    };
    let request = server
        .mock_async(|when, then| {
            when.method(POST).path(path);
            let response = then.status(status).json_body(json!({
                "error": { "message": "provider echoed google-api-key baidu-secret microsoft-key Release body with café and 東京 https://translation.example/secret?key=credential" }
            }));
            if let Some(value) = retry_after { response.header("retry-after", value); }
        })
        .await;
    let client = reqwest::Client::new();
    let endpoint = server.base_url();
    let provider: Box<dyn TranslationProvider> = match provider_id {
        "libretranslate" => Box::new(LibreTranslateProvider::new(client, endpoint, Some("libre-test-key".into()))),
        "baidu" => Box::new(BaiduTranslationProvider::new(client, endpoint, "baidu-app-id".into(), "baidu-secret".into(), "fixed-salt".into())),
        "google" => Box::new(GoogleTranslationProvider::new(client, endpoint, "google-project".into(), "google-api-key".into())),
        "microsoft" => Box::new(MicrosoftTranslationProvider::new(client, endpoint, "microsoft-key".into(), Some("eastasia".into()))),
        _ => unreachable!(),
    };

    let error = provider.translate(REQUEST).await.unwrap_err();
    let surfaced = format!("{error:?}");
    for secret in ["libre-test-key", "baidu-secret", "google-api-key", "microsoft-key", REQUEST.body, "translation.example"] {
        assert!(!surfaced.contains(secret), "{provider_id} leaked {secret} in {surfaced}");
    }
    (error, request.hits_async().await)
}
