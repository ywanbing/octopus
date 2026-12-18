# Octopus

[English](README.en.md)

Octopus 是一款本地优先的桌面 Release 跟踪器，用于集中查看你关注的软件、开源项目和依赖库的版本更新记录。

## 核心功能

### 项目与同步

- 在本地分组中添加 GitHub 或 Gitee 公共仓库，并在分组之间移动项目。
- 添加项目后立即同步，也可手动重新同步或取消正在进行的同步。
- 同步公开 Release；当仓库没有 Release 时，使用最近的 Tag 构建版本时间线。
- 显示同步状态、最后成功时间和失败原因，网络异常后可手动重试。

### Release 阅读

- 按项目浏览版本时间线，在历史 Release 之间快速切换。
- 查看版本号、标题、发布时间、作者、预发布标记和原始来源链接。
- 阅读原始 Release Notes，并查看附件名称、大小和下载次数等元数据。

### 中文翻译

- 将 Release Notes 翻译为简体中文，在原文和译文之间切换，并可重新翻译。
- 支持 LibreTranslate、Baidu、Google 和 Microsoft 翻译服务。
- 支持 OpenAI 兼容的 AI 服务，可配置多个方案、Base URL、模型、可选 API Key 和自定义请求头，并在保存前测试连接。

### 下载管理

- 从原始地址或已配置的镜像下载 Release 附件。
- 查看实时进度、传输速度、文件保存位置和失败原因。
- 支持暂停、继续、取消和重试任务；已完成任务可直接打开所在目录。
- 可按全部、进行中、已完成和失败状态筛选下载任务。

### 本地设置

- 界面语言支持跟随系统、简体中文和英文。
- 可配置 HTTP(S) 网络代理和下载目录。
- 可添加、编辑、启停、删除和排序自定义下载镜像。
- 分类保存网络、下载、镜像和翻译设置，切换分类时会提示处理未保存的修改。

### 本地优先

- 分组、项目、Release、附件、同步状态、翻译结果和下载任务保存在应用数据目录的 SQLite 数据库中。
- 翻译服务密钥、AI API Key 和敏感自定义请求头保存在操作系统凭据存储中，不写入 SQLite。
- 前端通过 Tauri commands 调用 Rust 后端，不直接访问数据库。

## 基本使用

1. 打开“项目”，创建分组或使用默认分组。按 Ctrl/Cmd + K 搜索，使用项目菜单置顶、移动或移除。移除项目会删除对应版本和译文，不会删除已下载文件。
2. 粘贴 GitHub/Gitee 仓库地址，或手动填写 Owner 和仓库名。添加后立即同步。导入导出使用 Octopus JSON，只包含分组和仓库；导入会跳过已有项目，不修改所属分组。
3. 在左侧选择项目，在版本时间线中选择 Release；需要更新时点击“立即同步”，同步过程中可取消。
4. 在 Release 详情中阅读原文。配置翻译服务后，可生成中文译文、切换原文/译文或重新翻译。
5. 在附件列表中选择原始源或镜像开始下载，再到“下载”页面查看和管理任务。
6. 在“动态”中按分组、未读和版本类型筛选，点击条目直接阅读对应版本，或点击“全部同步”刷新所有项目。导入后的项目可在这里首次同步。

## 设置说明

### 常规

选择界面语言和浅色、深色或系统主题。可设置订阅渠道及标签关键词，仅影响动态、未读标记和通知。定时同步、系统通知和关闭窗口后驻留托盘默认关闭；启用托盘后可在托盘菜单退出。定时同步仅在应用运行期间生效。

可选的 GitHub Token 保存在系统凭据库。无需为公开项目提供写入权限。

### 网络

可设置不含用户名和密码的 `http://` 或 `https://` 代理地址。GitHub、Gitee 和翻译请求使用该代理；镜像下载保持直连。

### 下载与镜像

- 选择并打开默认下载目录。
- 镜像使用 URL 模板配置；模板中的 `{url}` 会替换为原始附件地址。
- 镜像可独立启停和排序。Release 附件仍保留原始下载源，由用户选择具体来源。

### 翻译

可在两种模式之间切换：

- **翻译服务**：LibreTranslate、Baidu、Google 或 Microsoft。不同服务分别需要 Endpoint、App ID、Project ID、Region 或密钥等配置。
- **AI 翻译**：OpenAI 兼容的 Chat Completions 接口。每个方案包含名称、Base URL、模型、可选 API Key 和自定义请求头；可创建多个方案并选择当前方案。

翻译目标当前固定为简体中文。凭据由操作系统凭据存储管理；如果系统凭据服务不可用，界面会显示对应状态。

## 本地开发

### 环境要求

- Node.js 与 npm。
- Rust 工具链。
- 当前平台所需的 [Tauri 2 系统依赖](https://v2.tauri.app/start/prerequisites/)。

### 安装依赖并启动桌面开发环境

```bash
npm install
npm run tauri dev
```

### 测试与前端构建

```bash
npm run test
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
```

### 构建桌面安装包

```bash
npm run tauri build
```

构建产物由 Tauri 写入 `src-tauri/target/release/bundle/` 下的平台对应目录。

## 技术架构

- **Tauri 2**：桌面窗口、系统对话框、目录打开和前后端命令边界。
- **React 18 + Vite 5 + TypeScript**：项目、Release、下载和设置界面。
- **TanStack Query + Zustand**：异步服务端状态与轻量界面选择状态。
- **Rust**：GitHub/Gitee provider、同步取消、翻译 provider、网络路由、下载管理和 Tauri commands。
- **SQLite + SQLx**：本地业务数据、同步状态、翻译结果和下载任务持久化。
- **系统凭据存储**：翻译服务和 AI 方案的敏感凭据。

主要目录：

```text
src/app/                 应用壳与顶层导航
src/features/releases/  Release 时间线、阅读、翻译与附件入口
src/features/downloads/ 下载任务界面与实时事件
src/features/settings/  分类设置与配置校验
src/lib/commands.ts      前端 Tauri command 封装
src-tauri/src/           Rust 业务服务与桌面命令
src-tauri/migrations/    SQLite 数据库迁移
```

## 数据与隐私

- 应用不需要 Octopus 账号，业务数据默认只保存在本机。
- 项目同步、头像查询、网络测试和手动发起的翻译、摘要及下载会访问相应服务。使用 AI 翻译或摘要时，会向所配置的服务发送版本内容。
- 当前没有云同步或跨设备数据同步。

## 当前边界

面向 GitHub/Gitee 公开仓库。暂不支持 Octopus 账号、云同步、npm/PyPI 等其他软件源和移动端应用。暂停续传只在当前会话内可用；无法验证来源文件是否变化时将从头下载。
