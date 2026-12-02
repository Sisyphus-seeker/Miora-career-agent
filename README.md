# miora · Career Agent

miora 是一个在 Windows 本机运行的求职准备工作空间，集中管理面试练习、简历、学习笔记、日程和待办。

- **每日十题**按北京时间从本地题库生成一期。作答自动保存，首次查看参考答案后的新增文字标绿，重做前自动归档。
- **简历工作台**提供九套模板、实时预览和模板示例，支持本地编辑、导入及 PDF、图片和文字格式导出。
- **miora 学习助手**可在多个模块使用。配置 OpenAI 兼容服务后，可检索本地题库、讲解知识和整理笔记。联网能力由所选模型服务提供。
- **日程与待办**可在首页查看和维护，支持将工作空间数据导出备份。

## 在本机启动

需要 Windows、Python 3.9+，以及 Chrome 或 Microsoft Edge。配置并使用学习助手或简历 AI 功能时，需要 Node.js 22.18+。

```powershell
git clone https://github.com/Sisyphus-seeker/Miora-career-agent.git
cd Miora-career-agent
```

双击 `start.vbs` 后会打开专用浏览器窗口。关闭窗口后，本机服务自动结束。项目预先构建了简历前端，日常运行无需安装前端依赖。更多操作见[使用说明](使用说明.txt)，编辑器构建见[简历开发说明](resume-ui/README.md)。

首次启动会创建 `data/`。公开仓库自带 20 道原创演示题，可直接体验选题和作答。若已有自己有权使用的本地题库，可在启动前把题库 JSON 放到 `interview_bank/questions.json`，字段格式参见[演示题库](examples/interview-questions.json)。有对应的旧期快照时，可将原 `interview_bank/assets/catalog.json` 一起放回。迁移现有记录请先备份数据库，并使用已有题库。

本地数据库、模型密钥、浏览器配置、私人备份和原始第三方题库资料均保留在本机。使用模型功能时，相关输入会发送给你选择的模型服务。

## 回归检查

```powershell
python -m unittest discover -s tests
node tests/test-highlight.cjs
```

回归测试使用临时数据库和本机模拟模型。

## 第三方资源

- 简历编辑器融合了 [Magic Resume 2.0.12](https://github.com/JOYCEQL/magic-resume/releases/tag/v2.0.12)。原项目归属、许可证（含商业使用附加条款）和 miora 的改动记录见[许可证](resume-ui/magic/LICENSE)及[修改说明](resume-ui/magic/MIORA-CHANGES.txt)。
- 随应用提供的思源宋体和 Noto Sans 字体使用 SIL Open Font License 1.1，许可文件随[字体资源](resume-ui/public/fonts)提供。其他字体可按各自许可自行安装或使用系统字体。
- 公开版使用项目自带的默认品牌图。如需使用你自己的品牌图，可将文件保存为 `interview_bank/assets/miora-sphere.jpg`。
