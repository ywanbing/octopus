# Task 3 报告：后台下载状态机与会话内控制

## 结果

- 新增由 Rust/Tokio 托管的 `DownloadManager`，每个任务一个 worker，任务创建返回 `queued` 快照，worker 独立进入 `downloading` 并在终态后移除控制句柄。
- `DownloadNotifier` 与单调 `Clock` 均为可替换 trait；未实现 Tauri `AppHandle` notifier、命令或前端接线。
- 进度持久化与通知按 200ms 节流，状态转换及终态事件立即处理；最后进度在响应结束、暂停和终态前强制落库。Repository 时间戳提升到毫秒精度，支持速度计算。
- pause 中止当前响应读取、flush 并保留 part；resume 精确发送 `Range: bytes=N-`，仅对合法 `206`/`Content-Range` 追加。Range 被 `200` 忽略时精确截断并从头写入，通知快照携带 `range_restarted`；新响应无 `Content-Length` 时会清除旧总长度。
- 临时文件长度、Content-Range 起点/终点/总长度、Content-Length/实际响应长度不一致均失败；已追加的错误响应会同时回滚 part 与 DB 字节数。
- cancel 关闭响应、删除本任务 part 并进入 `canceled`；并发控制按任务串行，Cancel 不会被 Pause 覆盖。进入不可逆完成边界前关闭命令接收，避免持久化期间接受无法兑现的控制命令。
- completed 严格执行最后进度 → flush → sync_all → `persist_noclobber` → DB 终态 → 通知；完成落库失败会删除刚持久化的正式文件，再按失败语义落库。
- HTTP、网络、磁盘、目标名竞争和响应完整性失败均进入 `failed`；取消清理失败可从 queued/downloading/paused/interrupted 条件转换到 failed，终态条件更新不会覆盖其他终态。
- retry 仅接受 failed/canceled/interrupted，保留旧记录，重新解析当前 asset/source 快照、预留新路径并创建新 ID；completed 等非法状态返回稳定 `invalid_download_state`。
- 启动恢复批量将遗留 queued/downloading/paused 标记 `interrupted`，只删除记录的 part；此前清理失败且仍有 part 的 interrupted 记录会在下次恢复重试。

## RED 原始摘要

### worker 与基础进度

```text
cargo test --test download_manager worker -- --nocapture
error[E0432]: unresolved import `octopus_lib::download_manager`
error: could not compile `octopus` (test "download_manager") due to 1 previous error
exit code: 101
```

### pause / resume / cancel / Range

```text
cargo test --test download_manager pause -- --nocapture
error[E0599]: no method named `pause` found for struct `Arc<DownloadManager>`
error[E0599]: no method named `resume` found for struct `Arc<DownloadManager>`
error[E0599]: no method named `cancel` found for struct `Arc<DownloadManager>`
exit code: 101
```

### retry 与启动恢复

```text
cargo test --test download_manager retry -- --nocapture
error[E0599]: no method named `retry` found for struct `Arc<DownloadManager>`
error[E0599]: no method named `recover_interrupted` found for struct `Arc<DownloadManager>`
exit code: 101
```

### 响应回滚一致性

```text
cargo test --test download_manager failure_on_short_content_length -- --nocapture
assertion `left == right` failed
  left: 5
 right: 0
test result: FAILED. 0 passed; 1 failed; 31 filtered out
exit code: 101
```

该失败证明短响应虽然回滚了 part，旧实现没有同步回滚 DB `bytes_written`。

### 并发取消与清理失败

```text
cargo test --test download_manager cancel_ -- --nocapture
concurrent_cancel_cannot_be_overwritten_by_pause: Cancel 被后发 Pause 覆盖并返回 ControlUnavailable
cancel_cleanup_failure_transitions_paused_task_to_failed: 等待 Failed 超时，记录仍为 Paused
test result: FAILED. 1 passed; 2 failed; 33 filtered out
exit code: 101
```

### 完成落库失败回滚

```text
cargo test --test download_manager completed_db_transition_failure -- --nocapture
等待 Failed 超时，记录仍为 Paused；旧实现已持久化正式文件但无法从 paused 进入 failed
test result: FAILED. 0 passed; 1 failed; 35 filtered out
exit code: 101
```

### interrupted 清理重试

```text
cargo test --test download_manager recovery_retries -- --nocapture
assertion `left == right` failed
  left: []
 right: [<task-id>]
test result: FAILED. 0 passed; 1 failed; 35 filtered out
exit code: 101
```

## GREEN 原始摘要

分批 GREEN：

```text
cargo test --test download_manager worker -- --nocapture
cargo test: 3 passed (1 suite, 12 filtered, 0.16s)

cargo test --test download_manager pause -- --nocapture
cargo test: 1 passed (1 suite, 19 filtered, 0.16s)

cargo test --test download_manager resume -- --nocapture
cargo test: 3 passed (1 suite, 17 filtered, 0.09s)

cargo test --test download_manager cancel -- --nocapture
cargo test: 1 passed (1 suite, 19 filtered, 0.06s)

cargo test --test download_manager retry -- --nocapture
cargo test: 2 passed (1 suite, 30 filtered, 0.20s)

cargo test --test download_manager recovery -- --nocapture
cargo test: 1 passed (1 suite, 31 filtered, 0.02s)

cargo test --test download_manager failure_on_short_content_length -- --nocapture
cargo test: 1 passed (1 suite, 31 filtered, 0.03s)

cargo test --test download_manager cancel_ -- --nocapture
cargo test: 3 passed (1 suite, 33 filtered, 0.08s)

cargo test --test download_manager completed_db_transition_failure -- --nocapture
cargo test: 1 passed (1 suite, 35 filtered, 0.04s)

cargo test --test download_manager recovery_retries -- --nocapture
cargo test: 1 passed (1 suite, 35 filtered, 0.01s)
```

最终验收：

```text
cargo test --test download_manager
cargo test: 36 passed (1 suite, 0.33s)
exit code: 0

cargo test --test asset_download
cargo test: 15 passed (1 suite, 0.07s)
exit code: 0
```

以上最终输出均无编译警告。

## 真实行为覆盖

- 自建本地 TCP HTTP server 读取真实请求头，断言 Range 精确值，并提供分块慢响应、无 Content-Length、合法/非法 206、忽略 Range 的 200、HTTP 错误、断连和短响应。
- 测试逐项断言 part/正式文件存在性、长度与字节内容、no-clobber 外部赢家、其他文件不被删除、DB 状态/进度/总长度/错误码及完整通知快照。
- 真实并发测试覆盖多个 worker、Cancel/Pause 同时操作、完成 DB 条件转换失败；恢复测试覆盖只清记录路径及下一次启动重试清理。

## 最小 Repository 调整

- 新增 `reset_download_progress`，用于安全从头重启时精确清空旧 `total_bytes`，以及响应回滚时同步恢复 DB 字节数。
- Failed 条件转换允许从所有活动/可取消状态进入，保证取消清理失败可落库且不覆盖任何既有终态。
- Repository RFC3339 时间戳由秒提升到毫秒精度，满足 200ms 进度快照的速度计算输入。

## 自审与评审修复

- `controls` 与网络 `RwLock` 只用于短暂克隆/映射操作；不跨网络或文件 await 持有。每任务 action lock 仅串行控制调用，worker 的最终化 gate 在任何文件 await 前释放。
- `watch` 通道保持单 worker 模型；命令接收关闭发生在 no-clobber 前，并在 gate 内最后仲裁，终态后 Repository 条件更新和控制 map 清理阻止竞态覆盖。
- 独立 reviewer 指出的 Cancel 覆盖、persist 窗口、非 downloading 清理失败、完成落库正式文件残留、interrupted 清理不可重试及 failed 通知测试缺口，均加入真实回归测试并修复。

## 提交

- `功能：实现后台下载状态机与任务控制`

## 修改文件

- `src-tauri/src/download_manager.rs`
- `src-tauri/src/lib.rs`
- `src-tauri/src/db/repository.rs`
- `src-tauri/tests/download_manager.rs`
- `.superpowers/sdd/task-3-report.md`
