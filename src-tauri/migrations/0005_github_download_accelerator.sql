UPDATE download_mirrors
SET sort_order = sort_order + 1
WHERE NOT EXISTS (
    SELECT 1
    FROM download_mirrors
    WHERE id = 'builtin-github-accelerator'
       OR name = 'GitHub 加速'
);

INSERT INTO download_mirrors(
    id,
    name,
    url_template,
    enabled,
    sort_order,
    created_at,
    updated_at
)
SELECT
    'builtin-github-accelerator',
    'GitHub 加速',
    'https://gh-proxy.com/{url}',
    1,
    0,
    strftime('%Y-%m-%dT%H:%M:%SZ', 'now'),
    strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
WHERE NOT EXISTS (
    SELECT 1
    FROM download_mirrors
    WHERE id = 'builtin-github-accelerator'
       OR name = 'GitHub 加速'
);
