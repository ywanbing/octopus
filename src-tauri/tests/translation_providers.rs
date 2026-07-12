use httpmock::prelude::*;
use octopus_lib::translation::provider::{
    BaiduTranslationProvider, GoogleTranslationProvider, LibreTranslateProvider,
    MicrosoftTranslationProvider, TranslationError, TranslationProvider, TranslationRequest,
};
use serde_json::json;

const REQUEST: TranslationRequest<'static> = TranslationRequest {
    target_language: "zh-CN",
    title: Some("Octopus 2.4.1"),
    body: "Release body with café and 東京",
};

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
async fn every_provider_classifies_auth_rate_limit_and_server_failures_without_retrying() {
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
            assert!(matches!(error, TranslationError::Transient), "{provider_id} status {status}: {error:?}");
            assert_eq!(hits, 1, "{provider_id} server failures must not be retried automatically");
        }
    }
}

#[tokio::test]
async fn every_provider_classifies_non_authentication_4xx_as_invalid_requests() {
    for provider_id in ["libretranslate", "baidu", "google", "microsoft"] {
        let (error, hits) = provider_error(provider_id, 422, None).await;
        assert!(matches!(error, TranslationError::InvalidRequest), "{provider_id}: {error:?}");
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
