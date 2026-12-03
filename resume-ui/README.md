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

学习准备的本地 Markdown 解析包使用同一版本的 `markdown-exit`。需要更新该解析包时，用相同的依赖目录运行 `node build-study-markdown.mjs --deps <依赖目录>`。输出和许可证位于 `../interview_bank/assets/`。

`ResumeWorkbench.tsx` 管理分栏、移动端标签和预览定位，`ResumeStylesPanel.tsx` 管理模块与样式。 `main.tsx` 管理页面、导入导出及确认流程，`sync.ts` 管理浏览器暂存、数据库版本与补存。

A4 和长页 PDF 使用本地图像排版。打印入口通过独立的本地文档保留文字层。文字版 PDF 可在本机提取正文。

字段润色、全文校对和扫描 PDF 识别经 `/api/resumes/assist` 复用 miora 的模型配置。由用户选模型并手动发起，审核后再应用建议或保存识别结果。普通编辑和文件导出均在本机完成。

## 素材来源与 AI 审核

从素材库加入简历时，会重新核对所选素材，并将来源 ID、使用时版本、目标条目及实际使用的字段快照保存为可选的 `materialReferences`。内部备注和素材库的反向来源记录不复制到简历正文，也不随润色或校对输入发送给模型。

有记录的模块提供「查看素材来源」，可对照使用时的素材与当前简历；原素材更新或删除不会自动改写简历。旧简历仍兼容，不推断或补造历史来源。JSON 配置和备份保留来源元数据，正文导出不展示这些内部记录。

AI 结果先作为待审核建议；原文字段改变后不能直接应用旧润色结果，润色要求改变后需要重新生成。校对只应用能定位到唯一原文的建议，条目隐藏或移除后也会拒绝旧建议。取消或模型失败不自动修改简历，人工编辑与保存可继续。

保存继续使用已有版本与 `mutationId`；同一保存标识携带不同内容时返回冲突，不报告虚假成功。来源字段随现有 JSON 保存与备份往返，无需新增数据库表或迁移旧记录。

在仓库根目录可运行 `node tests/test-resume-ai.cjs` 验证异常模型结果的边界；来源保存、版本冲突和备份验证位于 `tests/test_resume_ai_integration.py`，与既有测试一起运行。
