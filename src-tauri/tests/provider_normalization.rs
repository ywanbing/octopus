use octopus_lib::providers::normalizer::{normalize_gitee_release, normalize_github_release};
use octopus_lib::providers::SourceKind;

#[test]
fn normalizes_github_release_without_losing_markdown_or_assets() {
    let raw = include_str!("fixtures/github_release_octopus_v2_4_1.json");
    let release = normalize_github_release(serde_json::from_str(raw).unwrap()).unwrap();

    assert_eq!(release.source, SourceKind::Github);
    assert_eq!(release.external_id, "198754");
    assert_eq!(release.tag_name, "v2.4.1");
    assert_eq!(release.title.as_deref(), Some("Octopus 2.4.1"));
    assert_eq!(release.original_body, "### Fixed\n- Windows tray refresh\n- Preserve original release notes\n");
    assert_eq!(release.published_at.as_deref(), Some("2026-06-30T08:15:00Z"));
    assert!(!release.is_prerelease);
    assert_eq!(release.assets.len(), 1);
    assert_eq!(release.assets[0].download_url, "https://github.com/octocat/octopus/releases/download/v2.4.1/octopus-2.4.1-x64.msi");
}

#[test]
fn normalizes_gitee_release_to_utc_and_preserves_prerelease() {
    let raw = include_str!("fixtures/gitee_release_octopus_v1_8_0.json");
    let release = normalize_gitee_release(serde_json::from_str(raw).unwrap()).unwrap();

    assert_eq!(release.source, SourceKind::Gitee);
    assert_eq!(release.external_id, "991122");
    assert_eq!(release.tag_name, "v1.8.0");
    assert_eq!(release.title.as_deref(), Some("八爪鱼 v1.8.0"));
    assert_eq!(release.original_body, "### 新增\n- 支持 Gitee Release\n- 保留原始发布说明\n");
    assert_eq!(release.published_at.as_deref(), Some("2026-06-28T02:20:00Z"));
    assert!(release.is_prerelease);
    assert_eq!(release.assets[0].download_url, "https://gitee.com/mindspore/mindspore/releases/download/v1.8.0/octopus-1.8.0-windows.zip");
}
