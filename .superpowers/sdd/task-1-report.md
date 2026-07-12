# Task 1 实施报告

## 修改文件

- `src-tauri/src/settings/mod.rs`
  - 新增 `SaveNetworkSettingsRequest`、`SaveMirrorSettingsRequest`、`SaveTranslationSettingsRequest`。
  - 新增三个分类保存入口；每个入口先获取共享 `save_lock`，再读取数据库中的最新记录并仅替换目标分类。
  - 提取镜像与翻译校验，以及共享的候选设置持久化、凭据补偿、数据库保存和运行时切换流程。
  - 保留旧 `SaveSettingsRequest` 和 `save_settings`，并让旧入口复用共享持久化流程。
- `src-tauri/tests/settings_persistence.rs`
  - 纳入任务开始前已编写的 RED 分类隔离、并发合并、凭据补偿、数据库回滚与 keyring 不可用测试。
- `.superpowers/sdd/task-1-report.md`
  - 本报告。

## RED（继承）

命令：

`cargo test --manifest-path src-tauri/Cargo.toml --test settings_persistence -- --nocapture`

实现前结果：编译失败（退出码 101），`E0432` 明确指出三个请求类型和三个保存函数均不存在；未出现测试 fixture 或语法错误。

## GREEN

命令：

`cargo test --manifest-path src-tauri/Cargo.toml --test settings_persistence -- --nocapture`

结果：退出码 0；`settings_persistence` 集成测试共 15 个，通过 15 个，失败 0 个，跳过 0 个；耗时 0.05 秒。

## 提交

- 提交信息：`功能：拆分设置分类保存边界`
- 提交：本报告所在提交（最终哈希见任务回传）。

## 自审

- **丢失更新：** 三个分类入口均在获取同一个 `save_lock` 后才调用 `repo.get_settings()`；并发请求按锁顺序读取前一请求已提交的记录，再合并自身分类，不会用锁外旧快照覆盖其他分类。
- **锁顺序：** 外层只持有共享保存锁；运行时读锁仅用于取得翻译协调器，随后释放；凭据操作和数据库 I/O 期间不持有运行时锁；数据库成功后才取得运行时写锁完成整体替换。未引入反向锁序。
- **回滚：** 凭据快照、按 provider 固定顺序应用、失败后按逆序补偿、补偿失败映射 `SettingsRollbackFailed`、数据库失败时补偿并保持旧运行时的行为和错误码均未改变。
- **原子切换：** 候选运行时在任何外部写入前构建；凭据写入成功后保存数据库；仅数据库成功后整体替换运行时。失败路径不会写入运行时。
- **不必要克隆：** 分类合并直接在数据库返回的拥有所有权的 `SettingsRecord` 上修改；保留的克隆用于构造有效凭据映射、回滚快照、运行时拥有值与返回完整视图，没有新增整份记录克隆。
- **兼容性：** 旧公开请求和 `save_settings` 保留原签名、锁、完整校验、凭据/数据库/运行时顺序及错误映射，并复用同一持久化 helper；仓库中的 `network_routing.rs` 仍覆盖旧入口。按任务约束未改动前端或 Tauri bridge。
- **评审结论：** 独立评审未发现实现层面的 Critical/Important 缺陷。评审提出旧入口应继续有验收覆盖；现有 `src-tauri/tests/network_routing.rs` 中仍有三个 `save_settings` 调用，且本任务明确要求不新增或改写已交付测试，因此未改动测试合同。

## Important 评审修复验证

命令：

`cargo test --manifest-path src-tauri/Cargo.toml --test settings_persistence -- --nocapture`

结果：退出码 0；`settings_persistence` 集成测试共 16 个，通过 16 个，失败 0 个，跳过 0 个；耗时 0.04 秒。

提交：`测试：补强设置持久化评审覆盖`（提交哈希见任务回传）。
