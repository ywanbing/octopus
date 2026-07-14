# AI Connection-Test Error Taxonomy Final Fix 8 Report

## Status

PASS — AI connection tests now preserve and render distinct invalid-request, network, timeout, authentication, not-found, rate-limit, other-HTTP, and invalid-provider-response outcomes end to end.

## RED

Observed before production edits:

- `cargo test --test translation_providers --test settings_persistence --test translation_blocked` exited `101`: the new tests could not resolve `TranslationError::{Network, Http}` or `AiTranslationTestError::{Network, Http}`.
- `npm test -- src/features/settings/TranslationSettingsPanel.test.tsx src/features/settings/SettingsPage.test.tsx src/lib/commands.test.ts src/i18n/messages.test.ts` failed 8 tests: `network` and `http` still rendered the invalid-response fallback, command error-code normalization did not exist, and both dictionaries lacked the new copy.
- Focused TypeScript diagnostics reported the expected missing `aiTranslationTestErrorCode` export before implementation (alongside test-matcher declarations omitted by that first diagnostic invocation).

## Implementation

- `checked` now retains non-timeout transport failures as `TranslationError::Network` and all otherwise-unclassified non-success statuses as `TranslationError::Http { status }`.
- AI connection-test conversion emits stable `network` and `http` command codes while keeping `provider` exclusive to invalid JSON or invalid OpenAI response shape/content.
- Normal release translation behavior is preserved at the command boundary: network and HTTP 5xx outcomes remain `retrying/provider_transient`; unexpected HTTP 4xx outcomes remain `failed/provider_invalid_request`; other non-success HTTP outcomes remain `failed/provider_error`.
- Frontend command parsing uses a closed error-code union and falls back unknown values to `provider` without displaying backend details.
- English and Simplified Chinese network and HTTP messages are distinct from timeout and invalid-response messages and tell the user what to check before retrying.
- Completed and in-flight connection-test feedback is cleared or discarded when the edited profile no longer matches the tested input.

## Tests

- Backend provider tests cover deterministic TLS-style non-timeout transport failure, request and response-body timeouts, 401/403, 404, 429, 400/418/500 and other shared-provider HTTP statuses, invalid JSON, and invalid OpenAI response shape/content.
- Settings tests cover command-level invalid URL and field validation, TLS-style network failure, 401/403, 404, 429, 400/418/500, invalid JSON/shape, and stable timeout conversion.
- Translation blocked-state tests cover retained retry/blocked/failed reasons for legacy variants plus network, HTTP 5xx, HTTP 4xx, and other HTTP statuses.
- TranslationSettingsPanel and SettingsPage tests cover both new messages and stale-result clearing after edits.
- Commands and i18n tests cover the complete stable code set and structurally matched bilingual copy.

Fresh verification before commit:

- `cargo test --test translation_providers --test settings_persistence --test translation_blocked` — 85 passed.
- `npm test -- src/features/settings/TranslationSettingsPanel.test.tsx src/features/settings/SettingsPage.test.tsx src/lib/commands.test.ts src/i18n/messages.test.ts` — 4 files passed, 110 tests passed.
- Focused `tsc --noEmit` diagnostics for the nine affected frontend source/test files with Vitest and jest-dom declarations — exit 0, no diagnostics.

## Commit

- Message: `修复：细分 AI 连接测试错误`

## Concerns

None identified in the requested scope. Six pre-existing modified `.superpowers/sdd/task-*-report.md` files were left untouched and unstaged. No formatter, linter, or project-wide suite was run, per assignment.
