# Octopus

Octopus 是桌面优先的开源软件版本更新记录应用，用来查看你关注的软件和开源库的更新历史。

## 第一版能力

- 添加 GitHub 或 Gitee 项目到本地分组。
- 按“分组 → 项目”切换关注的软件。
- 查看版本号、发布时间、来源链接、附件列表和原始发布说明。
- 数据全部保存到本机 SQLite：分组、项目、release、附件、同步状态和翻译占位都在本地。
- 中文翻译第一版只保留状态和数据结构；界面始终显示原文，并提示“中文翻译未配置”。
- 在分类设置页配置界面语言、网络代理、下载镜像顺序和翻译服务凭据；敏感凭据保存在本机。

## 技术栈

- Tauri 2 桌面壳。
- React + Vite + TypeScript 渲染器。
- Rust 后端负责 SQLite、GitHub/Gitee provider、同步状态和 Tauri commands。
- 前端只负责界面状态和调用 commands，不直连数据库。

## 开发命令

```bash
npm install
npm run test
npm run build
npm run tauri dev
```

Rust 后端测试：

```bash
cd src-tauri
cargo test
```

## 当前边界

第一版不支持账号同步、云同步、私有仓库、npm/PyPI、系统通知、后台托盘、真实 AI/机器翻译或移动端项目。多端预留只体现在 React UI 与 Rust command API 分离、provider 抽象和响应式 CSS。
