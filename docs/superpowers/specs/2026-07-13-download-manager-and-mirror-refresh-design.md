# 下载管理与镜像按钮实时刷新设计

**日期：** 2026-07-13  
**状态：** 已确认  
**已确认 UI：** `.superpowers/brainstorm/961-1783920529/content/download-manager-ui-v2.html`

## 1. 目标

1. 在主导航的“项目”下方、“设置”上方增加顶级页面“下载”。
2. 将 Release 文件下载改为后台任务，支持查看进度、暂停、继续和取消。
3. 下载管理页显示任务实际使用的下载地址，并明确区分原始下载和镜像加速下载。
4. 保存下载历史，但不支持应用重启后的断点续传。
5. 设置默认下载位置，并支持快捷打开下载文件夹。
6. 修复保存镜像设置后 Release 文件按钮不实时更新的问题。

## 2. 非目标

- 不增加下载限速或用户可配置的并发数。
- 不增加批量暂停、批量取消或清空历史。
- 不增加系统通知、托盘菜单或后台常驻。
- 不支持关闭应用后继续下载。
- 不支持跨应用重启的断点续传。
- 不调用外部下载器。

## 3. 已确认产品决策

- 点击 Release 文件的原始或镜像按钮后，直接下载到默认目录，不再逐次弹出保存对话框。
- 默认目录初始使用操作系统“下载”目录；用户可以在设置中修改。
- 同名文件不覆盖，自动生成 `文件名 (1).扩展名`、`文件名 (2).扩展名`。
- 已完成、失败、取消和中断任务跨重启保留。
- 应用退出时仍在下载或暂停的任务，下次启动后变为“已中断”，临时文件被清理，可从头重新下载。
- 当前会话内支持暂停和继续；继续优先使用 HTTP Range，从暂停点恢复。
- 服务端不支持 Range 时，继续操作会明确提示并从头开始。
- 下载任务保存解析后的最终 URL 快照；后续修改镜像设置不改变历史任务显示的来源和地址。

## 4. UI 设计

### 4.1 主导航

主导航顺序固定为：

1. 项目
2. 下载
3. 设置

“下载”使用与现有 Ant Design 图标风格一致的下载图标。导航继续使用当前 58px 深色竖向栏、左侧活动指示线和文字标签。

下载入口可以显示当前进行中任务数量角标；角标只统计“下载中”和“已暂停”的任务。

### 4.2 下载页面

下载页保持现有 Octopus 的浅色、紧凑型桌面界面风格。

#### 页头

- 标题：`下载`
- 说明：`管理 Release 文件下载、进度与历史记录`
- 右侧按钮：`打开下载文件夹`

#### 默认目录栏

页头下方显示：

- 当前默认下载目录完整路径。
- `修改位置`入口，点击后进入设置页的“下载设置”分类。

#### 状态筛选

- 全部
- 进行中
- 已完成
- 失败与取消

右侧显示当前总下载速度。没有活动下载时不显示速度。

#### 任务行

每条任务显示：

- 文件名。
- 项目名称、Release 标签和创建时间。
- 状态文字和非纯颜色状态标识。
- 已下载大小、总大小、百分比和实时速度。
- 下载来源：`原始`或`加速 · 镜像名称`。
- 最终解析后的完整下载地址。
- 完成任务显示最终保存路径。
- 失败任务显示明确错误和恢复建议。

下载地址和路径允许文本选择；超长内容在正常布局中截断，悬停或聚焦时可查看完整值。

#### 合法操作

| 当前状态 | 操作 |
| --- | --- |
| 下载中 | 暂停、取消 |
| 已暂停 | 继续、取消 |
| 已完成 | 打开文件夹 |
| 下载失败 | 重新下载 |
| 已取消 | 重新下载 |
| 已中断 | 重新下载 |

取消操作只删除未完成的 `.octopus-part` 临时文件，不删除已经完成的正式文件。

### 4.3 设置页

设置分类顺序调整为：

1. 通用
2. 网络
3. 下载设置
4. 下载源
5. 翻译

“下载设置”包含：

- 默认下载位置只读路径框。
- `选择文件夹`按钮。
- `打开`按钮。
- 未完成任务重启语义说明。
- `保存下载设置`按钮。

目录选择使用 Tauri Dialog 的目录模式。打开目录由受控 Tauri 命令调用 Tauri Opener：后端只允许打开当前默认下载目录，或已完成任务目标文件的父目录，不向前端授予任意路径打开权限。

### 4.4 Release 文件区域

Release 文件仍按当前结构显示多个下载源按钮：

- `原始下载`
- 各启用镜像的名称

点击按钮后：

1. 直接创建后台下载任务。
2. 按钮短暂显示“已加入下载”。
3. 不阻塞 Release 页面，不强制跳转下载页。
4. 下载导航角标同步更新。

保存新的启用镜像后，返回项目页时按钮必须已经出现，无需手动同步项目、刷新页面或重启应用。

## 5. 系统架构

采用 Rust 后端托管下载任务、SQLite 保存任务历史、Tauri 事件推送变化、React Query 管理前端快照的架构。

```mermaid
flowchart LR
  Release[Release 文件按钮] --> Start[start_download]
  Start --> Manager[DownloadManager]
  Manager --> Worker[Tokio 下载任务]
  Worker --> DB[(download_tasks)]
  Worker --> Event[download://changed]
  Event --> Cache[React Query 下载缓存]
  Cache --> Page[下载页面]
  Settings[下载设置] --> DB
  Settings --> Manager
```

### 5.1 后端职责

`DownloadManager` 加入 Tauri `AppState`，负责：

- 创建并登记当前会话下载任务。
- 保存每个活动任务的暂停、继续和取消控制句柄。
- 启动 Tokio 后台下载。
- 对进度数据库写入和 Tauri 事件进行节流。
- 在任务完成、失败、取消时原子更新最终状态。
- 应用启动时恢复历史，并把遗留活动状态转换为“已中断”。

下载 URL 解析从现有 `download_asset` 中提取为独立逻辑，继续遵守现有网络路由：

- 原始下载使用 canonical client，遵守代理设置。
- 镜像下载使用 no-proxy client，不经过代理。

### 5.2 前端职责

- 应用启动时注册一次 `download://changed` 监听器。
- 首次进入时调用 `list_downloads` 读取历史快照。
- 收到事件后按任务 ID 更新 React Query 的 `['downloads']` 缓存。
- Release 页面只负责创建任务和给出创建反馈，不维护网络流状态。
- 下载页根据任务状态渲染合法操作，不自行推导后端状态。

不使用固定频率轮询。

## 6. 命令与事件契约

### 6.1 Tauri 命令

- `start_download(asset_id, source_id) -> DownloadTaskView`
- `list_downloads() -> DownloadTaskView[]`
- `pause_download(task_id) -> DownloadTaskView`
- `resume_download(task_id) -> DownloadTaskView`
- `cancel_download(task_id) -> DownloadTaskView`
- `retry_download(task_id) -> DownloadTaskView`
- `save_download_settings(request) -> SettingsView`
- `open_download_folder(task_id: string | null) -> ()`

现有阻塞式 `download_asset(asset_id, source_id, destination)` 被完整替换，不保留兼容别名。

### 6.2 状态事件

事件名固定为：

```text
download://changed
```

事件载荷为完整的 `DownloadTaskView`，避免前端合并不完整增量时产生状态遗漏。

进度事件最多每 200ms 发送一次；状态转换和最终结果立即发送。

## 7. 下载任务模型

### 7.1 状态

```text
queued
  -> downloading
  -> paused
  -> completed
  -> failed
  -> canceled
  -> interrupted
```

允许的转换：

- `queued -> downloading | canceled | failed`
- `downloading -> paused | completed | failed | canceled`
- `paused -> downloading | canceled`
- `failed`、`canceled`、`interrupted` 为终止状态；“重新下载”保留旧记录并创建新的 `queued` 任务

已完成和其他终止任务不允许重新进入活动状态。

### 7.2 持久化字段

新增 `download_tasks` 表，保存：

- `id`
- `asset_id`
- `project_name`
- `release_tag`
- `file_name`
- `source_id`
- `source_kind`
- `source_name`
- `resolved_url`
- `destination_path`
- `temporary_path`
- `status`
- `bytes_written`
- `total_bytes`
- `error_code`
- `error_message`
- `created_at`
- `updated_at`
- `completed_at`

项目、Release 或 asset 被后续清理时，历史任务仍然可读，因此项目名称、Release 标签、文件名和来源信息必须保存为快照，不能只依赖外键关联。

## 8. 文件与暂停语义

### 8.1 文件写入

- 在目标目录写入隐藏的 `.octopus-part` 文件。
- 下载完成并成功刷新文件后，原子移动为正式文件。
- 目标文件名在任务创建时完成冲突检测和自动编号。
- 失败不会留下伪装成完整文件的目标文件。

### 8.2 当前会话暂停与继续

暂停时：

1. 停止当前网络请求。
2. 保留临时文件和已写入字节数。
3. 状态变为 `paused`。

继续时：

1. 读取临时文件长度。
2. 发送 `Range: bytes=<length>-`。
3. 服务端返回 `206 Partial Content` 时追加写入。
4. 服务端忽略 Range 并返回完整内容时，截断临时文件并从头开始。
5. 地址、总大小或响应不一致时，转为明确失败，避免拼接损坏文件。

### 8.3 应用重启

启动恢复阶段：

- `queued`、`downloading`、`paused` 全部变为 `interrupted`。
- 删除对应临时文件。
- 保留任务历史、已下载字节数和错误说明。
- 重新下载创建新的任务记录，从零开始。

## 9. 默认下载位置

`SettingsView` 增加 `downloadDirectory`。

- 没有持久化值时，Rust 端使用 `app.path().download_dir()`。
- 用户只能通过目录选择器选择目录，不提供可自由输入的路径框。
- 保存时验证目录存在且为目录。
- 实际创建任务时再次验证目录存在且可写。
- 验证失败时任务不启动，并返回可恢复的明确错误。
- 修改默认目录只影响之后创建的任务，不移动现有文件，也不改变历史任务路径。

## 10. 镜像按钮实时刷新修复

Release DTO 的 `downloadSources` 已由 `Repository::get_release` 根据启用镜像动态生成，后端无需重新同步项目。

当前问题位于 `SettingsPage.applySaveSuccess`：

```ts
if (category !== 'mirrors') void queryClient.invalidateQueries({ queryKey: ['releases'] });
```

条件方向错误，导致保存镜像时恰好不刷新 Release。

修复为：

- 仅 `category === 'mirrors'` 时失效 `['releases']` 查询。
- 等待失效操作提交后再显示保存完成状态。
- 网络和翻译设置不触发无关的 Release 刷新。
- 保存镜像后，当前项目的活动 Release 查询在后台重新获取；返回项目页直接显示新按钮。

## 11. 错误处理

必须覆盖：

- 默认目录不存在或不可写。
- asset 或镜像不存在。
- 下载 URL 无效。
- HTTP 非成功状态。
- 网络中断。
- 磁盘写入或最终重命名失败。
- 服务端不提供 `Content-Length`。
- 服务端不支持 Range。
- 临时文件长度与服务器响应不一致。
- 应用重启留下的活动任务。

没有 `Content-Length` 时使用不确定进度样式，只显示已下载字节数和速度，不伪造百分比。

## 12. 无障碍与交互约束

- 所有图标按钮具有可访问名称。
- 交互目标最小 44×44px。
- 状态不能只通过颜色表达，必须同时显示文字。
- 键盘焦点可见，顺序与视觉顺序一致。
- 动态进度通过节流后的 `aria-live="polite"` 状态播报，不在每个数据块到达时重复播报。
- 取消属于破坏性操作，使用危险色，但不额外弹确认框；它不删除正式文件。
- 尊重 `prefers-reduced-motion`，进度更新不使用装饰性动画。

## 13. 验收标准

1. 主导航按“项目、下载、设置”顺序显示并可键盘操作。
2. 点击 Release 原始或镜像按钮后立即创建任务，不弹保存对话框。
3. 下载任务离开下载页后仍继续运行。
4. 下载页实时显示进度、速度、来源名称、最终 URL 和目标路径。
5. 暂停、继续、取消均真实影响后端请求和临时文件。
6. 支持 Range 的服务器从暂停点继续；不支持时明确提示并安全地从头开始。
7. 完成文件不会被覆盖，失败或取消不会留下正式文件。
8. 历史跨重启保留；活动任务重启后变为“已中断”且不能断点续传。
9. 默认目录可选择、保存并快捷打开，修改后只影响新任务。
10. 保存启用镜像后，Release 文件按钮实时出现，无需同步、刷新或重启。
11. 原始下载继续遵守代理设置，镜像下载继续绕过代理。
12. 现有 Release 翻译、同步和设置分类的行为不回归。
