# miora · Career Agent

miora 是一个在 Windows 本机运行的求职准备工作空间，集中管理面试练习、学习资料、简历、岗位投递及日程。

- **学习准备**包含练习、复盘、学习笔记与知识库。每日十题按北京时间从本地题库选题。作答自动保存，首次查看参考答案后的新增文字标绿，重做前自动归档。
- **知识库**支持上传 DOCX、Markdown、TXT 和文字版 PDF，也可在学习笔记里点击「加入知识库」。可以创建文件夹、上传到指定文件夹或移动已有资料。本机提取和检索正文。配置模型后，可选择资料进行带出处的问答，并将审核过的题目保存为专题练习。
- **Markdown 写作**支持格式工具栏、预览和分栏。学习笔记使用独立滚动的阅读和编辑区。含 Markdown 标题的笔记和资料可通过可折叠大纲定位。知识库卡片提供正文预览，点击后打开资料详情。
- **简历工作台**提供九套模板、实时预览和 PDF、图片及文字格式导出。导入时可核对按模块识别的内容。独立素材库按类别管理个人资料、经历等条目和备注，编辑简历时可选择素材并查看引用来源。
- **岗位投递**支持手动录入岗位、按投递阶段查看看板或列表、在详情中预览投递版本，并选择、上传或新建简历。独立「优化简历」页左侧预览，右侧编辑并审核 JD 优化建议。确认所用版本时可另存到简历库，也可只保留在当前岗位。实际发送在招聘原站完成，发送后回到 miora 登记并保存简历快照。
- **miora 学习助手**可在多个模块使用。配置 OpenAI 兼容服务后，可检索本地题库、讲解知识和整理笔记。联网能力由所选模型服务提供。完成回答中的代码、表格、引用和列表可分别一键复制；代码复制为纯文本，其他块保留 Markdown 格式，原有整条回答复制仍可使用。知识库问答与笔记阅读使用相同的内容块复制能力。
- **日程与待办**可在首页查看和维护，支持将工作空间数据导出备份。

## 在本机启动

需要 Windows、Python 3.9+，以及 Chrome 或 Microsoft Edge。使用学习助手、知识库 AI、简历 AI 或岗位 JD 优化时，需要 Node.js 22.18+。

使用知识库的 PDF 文本提取功能时，可为启动应用使用的 Python 安装 `python -m pip install pypdf`。扫描版 PDF 需先添加文字层。

```powershell
git clone https://github.com/Sisyphus-seeker/Miora-career-agent.git
cd Miora-career-agent
```

双击 `start.vbs` 后会打开专用浏览器窗口。关闭窗口后，本机服务自动结束。项目预先构建了简历前端，日常运行无需安装前端依赖。更多操作见[使用说明](使用说明.txt)，编辑器构建见[简历开发说明](resume-ui/README.md)。

首次启动会创建 `data/`。公开仓库自带 20 道原创演示题，可直接体验选题和作答。若已有自己有权使用的本地题库，可在启动前把题库 JSON 放到 `interview_bank/questions.json`，字段格式参见[演示题库](examples/interview-questions.json)。有对应的旧期快照时，可将原 `interview_bank/assets/catalog.json` 一起放回。迁移现有记录请先备份数据库，并使用已有题库。

本地数据库、模型密钥、浏览器配置、私人备份和原始第三方题库资料均保留在本机。使用模型功能时，相关输入会发送给你选择的模型服务。

模型服务使用系统信任的证书并保留 HTTPS 校验。如果提示证书校验失败，请检查系统时间、接口地址及所用代理的证书配置。岗位 JD 优化会分别提示认证失败、额度不足、限流、连接异常和结果格式错误，失败后仍可手动编辑和保存简历。

JD 优化会逐条核验模型建议。引用不存在的项目、非 JD 原文或无效字段的条目会被过滤，并在建议区提示数量；其余有效建议仍可逐条审核。整批结果均无效时会提示重新生成，不会改写简历。诊断日志仅记录校验类型和数量，不保存完整回答或私人正文。

## 开发规范

开发涉及 AI 能力、Agent 工具或相关数据接口时，先阅读[开发约定](AGENTS.md)和[模块 AI 接入规范](docs/Miora_Module_AI_Integration_Standard.md)。模块按阶段接入公共模型能力与业务服务，规范正文随仓库维护。

## 回归检查

```powershell
python -m unittest discover -s tests
node tests/test-highlight.cjs
node tests/test-resume-ai.cjs
node tests/test-study-markdown.cjs
```

回归测试使用临时数据库和本机模拟模型。

## 第三方资源

- 简历编辑器融合了 [Magic Resume 2.0.12](https://github.com/JOYCEQL/magic-resume/releases/tag/v2.0.12)。原项目归属、许可证（含商业使用附加条款）和 miora 的改动记录见[许可证](resume-ui/magic/LICENSE)及[修改说明](resume-ui/magic/MIORA-CHANGES.txt)。
- 随应用提供的思源宋体和 Noto Sans 字体使用 SIL Open Font License 1.1，许可文件随[字体资源](resume-ui/public/fonts)提供。其他字体可按各自许可自行安装或使用系统字体。
- 公开版使用项目自带的默认品牌图。如需使用你自己的品牌图，可将文件保存为 `interview_bank/assets/miora-sphere.jpg`。
