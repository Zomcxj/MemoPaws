# MemoPaws

基于 Rust、Tauri 和 React 的 Windows 桌面笔记与密钥管理工具。

## 核心能力

- Markdown 备忘录、搜索、渲染与本地持久化
- 启动默认进入独立工作台；工作台提供统一文本搜索、键盘上下选择、明确复制/打开、最近剪贴板（含图片缩略图）、固定/最近修改笔记、截图和新建笔记入口
- 笔记库提供分类/列表/编辑阅读三栏、修改时间排序、固定、可恢复归档和批量标签；归档与工作台默认列表隔离，元数据安全保存在 memo 目录 sidecar
- 全局搜索和工作台搜索支持剪贴板文本与笔记精确跳转，并丢弃清空后的过期响应；截图支持复制并退出，复制失败保留选区
- 加密密钥库，支持主密码锁定、解锁与排序
- 文本与图片剪贴板历史（重复自动去重置顶）；图片条目按需加载近视口缩略图，预览与复制始终使用原图
- 截图 OCR、翻译、裁剪、图像预处理与操作历史；识别/翻译结果可一键存为备忘录
- 截图选区可保存为 PNG、复制，或置顶为透明圆角钉图；支持多张独立钉图（互不覆盖、可分别关闭），滚轮等比缩放，关闭最后一张钉图后按首张钉图前的状态恢复主界面
- 截图选区支持标注后再导出：箭头、矩形、画笔、文字与马赛克五种工具，颜色/线宽可调，支持撤销/重做；预览与导出使用同一合成器，所见即所得
- 离线 OCR：调用 Windows 自带的本地识别引擎（Media OCR），在识别页与截图浮层均可使用；只列出系统已安装的 OCR 语言，不自动下载语言包、不静默联网、失败不回退到云识别；窄图识别为空时自动放大补边重试一次；识别文本进入本地历史
- Windows 全局快捷键与文字替换
- 深浅色主题与跟随系统切换
- 系统托盘速览面板（单击弹出翻译 / 剪贴板 / Markdown 轻编辑面板，支持失焦隐藏与图钉固定；双击打开完整桌面）和可配置的关闭行为；详见[设计说明](docs/design/2026-12-23-tray-panel-design.md)与[实现计划](docs/implementation/2026-12-23-tray-panel.md)
- 自动检查更新：每小时比对 GitHub Releases，在侧边栏设置入口显示角标，并可在应用内下载安装包或离线包完成升级

## 环境要求

- Windows 10/11
- Rust stable（2021 edition）
- Node.js 18+ 与 npm

## 快速开始

```bash
npm --prefix frontend install
npm --prefix frontend exec -- tauri dev
```

开发命令会启动前端开发服务器并打开 Tauri 窗口。生产构建使用：

```powershell
$env:RUST_MIN_STACK='67108864'
$env:CARGO_BUILD_JOBS='2'
npm --prefix frontend exec -- tauri build --bundles nsis
```

Windows 上必须设置这两个环境变量（默认大栈与全量并行会打爆提交内存），详见[贡献指南](docs/CONTRIBUTING.md)。

## 文档

- [用户指南](docs/USER_GUIDE.md)：功能、快捷键、数据目录和配置
- [贡献指南](docs/CONTRIBUTING.md)：开发、测试、构建和提交规范
- [版本发布](https://github.com/Zomcxj/MemoPaws/releases)：Windows 安装包与发布说明

## 许可

本项目采用 [MIT License](LICENSE)。
