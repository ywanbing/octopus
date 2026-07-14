# Final Fix 7 Report

## Status

Completed. AI base URL validation now uses the same contract in frontend draft validation, backend settings persistence/test validation, and OpenAI provider construction: HTTP(S), host required, no credentials, query, or fragment. Path-only URLs remain valid, and backend trailing-slash normalization remains unchanged.

## TDD Evidence

RED was observed before production edits:

- `cargo test --test settings_persistence`: the query URL was persisted instead of returning `InvalidSettings`.
- `npm test -- src/features/settings/TranslationSettingsPanel.test.tsx src/features/settings/SettingsPage.test.tsx`: query/fragment validation, routing, focus, and command-blocking cases failed.
- `cargo test --test translation_providers openai_rejects_invalid_base_urls_at_construction`: credential-bearing URLs were accepted by the runtime constructor.
- A focused frontend regression also demonstrated that empty query/fragment delimiters (`?` and `#`) were accepted before the final validator adjustment.

## Verification

- `cargo test --test settings_persistence` — 44 passed.
- `npm test -- src/features/settings/TranslationSettingsPanel.test.tsx src/features/settings/SettingsPage.test.tsx` — 88 passed across 2 files.
- `cargo test --test translation_providers openai_rejects_invalid_base_urls_at_construction` — 1 passed, 19 filtered out.
- Focused `tsc --noEmit` diagnostics for the validator and two affected test files — exit 0, no diagnostics.

## Concerns

None identified. Existing `profile_base_url_invalid`, backend `InvalidSettings`, and test-AI `invalid_request` error contracts were preserved.
