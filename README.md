# 影音工作台 · 浏览器版

纯静态的单页工具，所有音视频处理都在浏览器内完成（ffmpeg.wasm），文件不会上传到任何服务器。

## 功能

- MP4 视频拼接（参数一致时无损拼接，否则自动统一转码）
- MP3 音频合并（可统一响度）
- 从 MP4 提取 MP3（可裁剪区间）
- 视频配背景音乐（混合 / 替换原声，音乐自动循环）
- 片段裁剪（导出 MP4 / MP3，支持极速不重编码）
- 格式导出（分辨率、CRF、目标码率可调）
- 视频去水印（MP4 / MOV 框选区域，裁切 / 纯色 / 模糊 / 马赛克 / 邻域修复，导出 MP4 并保留原声）
- 动图 / 手机动态照片去水印：GIF、安卓 `.jpg` 内嵌视频、iPhone `.livp`，可导出 MP4，也可重打包回动态照片（安卓 `.jpg` / Live Photo `.livp`）
- QQ 音乐加密格式解密（`.qmc3` / `.qmcflac` / `.mflac` / `.mgg` 等，导出 MP3）

素材库和成品保存在浏览器 IndexedDB 里，刷新页面不会丢；清空浏览器数据会一并清除。

## 本地预览

在仓库根目录执行任意静态服务器即可，例如：

```powershell
npx serve .
```

然后打开提示的地址（需要 http/https，不能直接双击 index.html，因为 Web Worker 与 wasm 在 `file://` 下受限）。

## 部署到 GitHub Pages

1. 新建仓库（例如 `media-workbench`），把本目录所有文件放到仓库**根目录**；
2. 推送后进入仓库 Settings → Pages，Source 选择 `Deploy from a branch`，分支 `main`、目录 `/ (root)`；
3. 等 Actions 完成，访问 `https://<用户名>.github.io/media-workbench/`。

仓库内已包含 `.nojekyll`，避免 Jekyll 处理 wasm 等资源。

## 限制（重要）

- 首次打开需要加载约 32MB 的 ffmpeg 核心，之后走浏览器缓存；
- 转码速度约为本地原生 ffmpeg 的 1/5～1/10，长视频会明显变慢；
- 单文件建议不超过 300MB，硬上限 1.5GB；超大文件请用本地服务版；
- 手机端内存有限，处理大文件容易失败；
- 动态 WebP 暂不支持（内置 ffmpeg 无法解码 ANIM/ANMF）；
- QQ 音乐 `STag` / `musicex` 加密的密钥不在文件里，无法离线解密；
- 去水印对**移动水印**无效，只适合位置固定的水印。
- 动态照片只处理**内嵌视频**：HEIC/JPEG 静态封面上的水印不会被修改；保留动态格式时，封面保持原样。`.heic` 单独导入不支持（内置 ffmpeg 无 HEIC 解码），Live Photo 请导入 `.livp`。

## 第三方组件

- [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm)（MIT）：浏览器内转码
- [@xhacker/qmcwasm](https://www.npmjs.com/package/@xhacker/qmcwasm)（Apache-2.0）：QQ 音乐加密格式解密