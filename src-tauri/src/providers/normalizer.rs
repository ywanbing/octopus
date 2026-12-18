use super::{CanonicalAsset, CanonicalRelease, ProviderError, SourceKind};
use chrono::{DateTime, SecondsFormat, Utc};
use serde::Deserialize;

#[derive(Debug, Deserialize)]
pub struct GitHubReleaseRaw {
    pub html_url: Option<String>,
    pub id: serde_json::Value,
    pub tag_name: String,
    pub name: Option<String>,
    pub body: Option<String>,
    #[serde(default)] pub draft: bool,
    #[serde(default)] pub prerelease: bool,
    pub created_at: Option<String>,
    pub published_at: Option<String>,
    pub author: Option<GitHubAuthor>,
    pub assets: Option<Vec<GitHubAsset>>,
}
#[derive(Debug, Deserialize)] pub struct GitHubAuthor { pub login: Option<String> }
#[derive(Debug, Deserialize)] pub struct GitHubAsset {
    pub id: serde_json::Value,
    pub name: String,
    pub content_type: Option<String>,
    pub size: Option<i64>,
    pub download_count: Option<i64>,
    pub browser_download_url: String,
    pub digest: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct GiteeReleaseRaw {
    pub html_url: Option<String>,
    pub id: serde_json::Value,
    pub tag_name: String,
    pub name: Option<String>,
    pub body: Option<String>,
    #[serde(default)] pub prerelease: bool,
    pub created_at: Option<String>,
    pub published_at: Option<String>,
    pub author: Option<GiteeAuthor>,
    pub assets: Option<Vec<GiteeAsset>>,
}
#[derive(Debug, Deserialize)] pub struct GiteeAuthor { pub login: Option<String>, pub name: Option<String> }
#[derive(Debug, Deserialize)] pub struct GiteeAsset {
    pub id: serde_json::Value,
    pub name: String,
    pub content_type: Option<String>,
    pub size: Option<i64>,
    pub download_count: Option<i64>,
    pub browser_download_url: String,
}

#[derive(Debug, Deserialize)]
pub struct TagRaw { pub name: String, pub commit: Option<serde_json::Value> }

pub fn normalize_github_release(raw: GitHubReleaseRaw) -> Result<CanonicalRelease, ProviderError> {
    let mut metadata = serde_json::json!({ "assets_complete": raw.assets.is_some() });
    let assets = raw.assets.unwrap_or_default().into_iter().map(|asset| {
        let external_id = id_to_string(&asset.id);
        if let Some(digest) = asset.digest {
            metadata["assetDigests"][&external_id] = serde_json::Value::String(digest);
        }
        CanonicalAsset {
            external_id, name: asset.name, download_url: asset.browser_download_url,
            content_type: asset.content_type, size_bytes: asset.size, download_count: asset.download_count,
        }
    }).collect();
    normalize_release(
        SourceKind::Github,
        id_to_string(&raw.id),
        raw.tag_name,
        raw.name,
        raw.body,
        raw.html_url,
        raw.published_at.or(raw.created_at),
        raw.author.and_then(|a| a.login),
        raw.draft,
        raw.prerelease,
        metadata.to_string(),
        assets,
    )
}

pub fn normalize_gitee_release(raw: GiteeReleaseRaw) -> Result<CanonicalRelease, ProviderError> {
    normalize_release(
        SourceKind::Gitee,
        id_to_string(&raw.id),
        raw.tag_name,
        raw.name,
        raw.body,
        raw.html_url,
        raw.published_at.or(raw.created_at),
        raw.author.and_then(|a| a.name.or(a.login)),
        false,
        raw.prerelease,
        serde_json::json!({ "assets_complete": raw.assets.is_some() }).to_string(),
        raw.assets.unwrap_or_default().into_iter().map(|a| CanonicalAsset {
            external_id: id_to_string(&a.id), name: a.name, download_url: a.browser_download_url,
            content_type: a.content_type, size_bytes: a.size, download_count: a.download_count,
        }).collect(),
    )
}

pub fn normalize_tag(source: SourceKind, tag_name: String) -> CanonicalRelease {
    CanonicalRelease {
        source,
        external_id: format!("tag:{tag_name}"),
        title: Some(tag_name.clone()),
        tag_name,
        original_body: String::new(),
        published_at: None,
        source_url: None,
        author_name: None,
        is_draft: false,
        is_prerelease: false,
        metadata_json: "{}".into(),
        assets: vec![],
    }
}

fn normalize_release(
    source: SourceKind,
    external_id: String,
    tag_name: String,
    name: Option<String>,
    body: Option<String>,
    source_url: Option<String>,
    published_at: Option<String>,
    author_name: Option<String>,
    is_draft: bool,
    is_prerelease: bool,
    metadata_json: String,
    assets: Vec<CanonicalAsset>,
) -> Result<CanonicalRelease, ProviderError> {
    let published_at = published_at.map(|v| to_utc_iso(&v)).transpose()?;
    let title = name.and_then(|v| if v.trim().is_empty() { None } else { Some(v) }).or_else(|| Some(tag_name.clone()));
    Ok(CanonicalRelease { source, external_id, tag_name, title, original_body: body.unwrap_or_default(), published_at, source_url, author_name, is_draft, is_prerelease, metadata_json, assets })
}

fn id_to_string(value: &serde_json::Value) -> String {
    value.as_str().map(ToOwned::to_owned).unwrap_or_else(|| value.to_string())
}

fn to_utc_iso(value: &str) -> Result<String, ProviderError> {
    let parsed = DateTime::parse_from_rfc3339(value).map_err(|err| ProviderError::Normalization(err.to_string()))?;
    Ok(parsed.with_timezone(&Utc).to_rfc3339_opts(SecondsFormat::Secs, true))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[test]
    fn omitted_assets_are_not_an_empty_snapshot_and_digests_follow_external_ids() {
        let mut raw = json!({"id": 1, "tag_name": "v1"});
        let github = normalize_github_release(serde_json::from_value(raw.clone()).unwrap()).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&github.metadata_json).unwrap()["assets_complete"], false);
        raw["assets"] = Value::Null;
        let gitee = normalize_gitee_release(serde_json::from_value(raw.clone()).unwrap()).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&gitee.metadata_json).unwrap()["assets_complete"], false);
        raw["assets"] = json!([]);
        let empty = normalize_gitee_release(serde_json::from_value(raw.clone()).unwrap()).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&empty.metadata_json).unwrap()["assets_complete"], true);
        raw["assets"] = json!([
            {"id": 12, "name": "tool", "browser_download_url": "https://example.com/tool", "digest": "sha256:abcd"},
            {"id": 13, "name": "tool2", "browser_download_url": "https://example.com/tool2", "digest": null}
        ]);
        let release = normalize_github_release(serde_json::from_value(raw).unwrap()).unwrap();
        let metadata: Value = serde_json::from_str(&release.metadata_json).unwrap();
        assert_eq!(metadata["assetDigests"], json!({"12": "sha256:abcd"}));
    }
}
