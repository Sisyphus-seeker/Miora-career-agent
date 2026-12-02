# miora 简历模块

此目录为本地融合源码。`magic/src` 来自用户提供的 Magic Resume 2.0.12 副本；原目录不变，许可证与改动清单见 `magic/LICENSE`、`magic/MIORA-CHANGES.txt`。

正常运行使用已经构建的 `../interview_bank/resume-editor`，通过项目 `start.vbs` 启动即可，无需另外运行 Node 或 Next.js。

## 重新构建

在此目录执行：

```powershell
node build.mjs --deps 'D:/Documents/小小练手/magic-resume-2.0.12'
```

`--deps` 指向具有本项目 `package.json` 所需依赖的目录，仅从其 `node_modules` 读取依赖与 PDF 字体资源，不写入该目录。也可在此目录安装所列依赖后执行 `node build.mjs`。

输出目录会重新生成。字体、PDF 中文映射、模板资源均随输出保存在本地。编辑与保存通过同源 `/api/resumes` 访问 Python/SQLite。

`ResumeWorkbench.tsx` 管理分栏、移动端标签和预览定位，`ResumeStylesPanel.tsx` 管理模块与样式。 `main.tsx` 管理页面、导入导出及确认流程，`sync.ts` 管理浏览器暂存、数据库版本与补存。

A4 和长页 PDF 使用本地图像排版。打印入口通过独立的本地文档保留文字层。文字版 PDF 可在本机提取正文。

字段润色、全文校对和扫描 PDF 识别经 `/api/resumes/assist` 复用 miora 的模型配置。由用户选模型并手动发起，审核后再应用建议或保存识别结果。普通编辑和文件导出均在本机完成。
