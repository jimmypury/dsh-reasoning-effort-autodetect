# DSH 思考强度自动探测

[![License](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)
[![npm version](https://img.shields.io/npm/v/@jimmypury/dsh-reasoning-effort-autodetect)](https://www.npmjs.com/package/@jimmypury/dsh-reasoning-effort-autodetect)
[![npm downloads](https://img.shields.io/npm/dm/@jimmypury/dsh-reasoning-effort-autodetect)](https://www.npmjs.com/package/@jimmypury/dsh-reasoning-effort-autodetect)
[![CI](https://github.com/jimmypury/dsh-reasoning-effort-autodetect/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/jimmypury/dsh-reasoning-effort-autodetect/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/jimmypury/dsh-reasoning-effort-autodetect)](https://github.com/jimmypury/dsh-reasoning-effort-autodetect/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/jimmypury/dsh-reasoning-effort-autodetect/total)](https://github.com/jimmypury/dsh-reasoning-effort-autodetect/releases)

为 DeepSeek Harness（DSH）的第三方模型补全可选思考强度。插件按模型读取供应商声明的档位，缺失时再查询公共目录和本地规则。结果直接用于 DSH 原生模型选择器。

## 快速开始

在 DSH `0.3.0-rc.4` 和 Node.js `26.15.1` 上测试。插件用于默认的 `llm-pi-ai` 适配器，无需额外安装 npm 依赖。启用后会自动保存档位，影响同一配置下的所有会话。

### 从 npm 安装

使用 DSH Web 配置时，在终端执行以下命令。已启用 `@local` 本地开发版的用户请先停用它，避免注册同一插件两次。

```sh
dsh plugin --profile web add @jimmypury/dsh-reasoning-effort-autodetect
```

若要固定安装 2.0.1，可在包名末尾加上 `@2.0.1`。如果插件列表没有刷新，请重启 DSH Web 并刷新网页。

如果 npm 索引暂时返回 `E404`，可以直接使用官方注册表的 2.0.1 压缩包地址。

```sh
dsh plugin --profile web add https://registry.npmjs.org/@jimmypury/dsh-reasoning-effort-autodetect/-/dsh-reasoning-effort-autodetect-2.0.1.tgz
```

### 从文件或源码安装

也可以从 [GitHub Releases](https://github.com/jimmypury/dsh-reasoning-effort-autodetect/releases/latest) 下载 `.tgz` 和 `SHA256SUMS`。将两者放在同一目录，执行 `sha256sum -c SHA256SUMS`。校验通过后解压，安装时选择其中的 `package` 目录。此方式无需配置 npm 登录。

开发者可以直接克隆源码。本地开发包使用 `@local`，发布包使用 `@jimmypury`。两者注册同一插件，请只启用一份。

```sh
git clone https://github.com/jimmypury/dsh-reasoning-effort-autodetect.git
```

打开「插件 → 添加插件」，选择包含 `package.json` 和 `cordis.patch.yml` 的目录并启用。使用本地目录安装时，请保留该目录。

### 验证安装

1. 在 DSH 的「设置 → 模型」中配置供应商和模型。如有其他插件自动填写思考强度，请先关闭其自动填充功能。
2. 在聊天输入框发送 `/efforts`。首次扫描可能需要数秒。确认模型的档位和来源，再重新打开模型选择器。
3. 若看到「协议推断」，先核对供应商文档。只有发送该模型下方的确认命令才会写入推断值。

例如，某网关只为一个模型返回 `high` 和 `max`，另一个模型没有任何档位信息。查询结果可能如下，示例确认码无法用于你的会话。

```text
共 2 项，1 项待确认。第 1/1 页。
gateway/private-model · 协议推断 · openai-completions · off / low / medium / high
仅为猜测，确认写入请发送 /efforts accept 8a3b72c9d105
gateway/reasoner · 供应商 · high / max
重新探测 /efforts refresh
```

## 档位从哪里来

| 顺序 | 来源 | 处理方式 |
| --- | --- | --- |
| 1 | 手动设置 | 保留已有 `reasoningEfforts` 映射或 `false`。手动改动自动结果后也会受到保护。 |
| 2 | 当前供应商 | 从 API 基址的模型列表按 ID 读取明确档位。 |
| 3 | [models.dev](https://models.dev/api.json) | 优先按供应商和模型 ID 匹配，再参考命名空间和原厂。其他来源的明确列表互相冲突时继续查知识库。 |
| 4 | 内置知识库 | 先匹配模型 ID，再看显示名。按词边界选择最长规则。 |
| 5 | 协议推断 | 给出候选值，逐个确认后才写入。忽略建议即可保持原状。 |

明确声明不支持推理时停止回退。仅有支持标记、开关或令牌预算时继续查找具体档位。若结果与供应商的默认强度冲突，跳过写入。继承 DSH 模型目录时使用 `modelOverrides`，已有原生档位仅允许供应商或 models.dev 的明确档位覆盖。未知协议没有可用推断时会说明原因。

## 在输入框中操作

- `/efforts` 显示最近一次扫描，待确认的模型排在前面。每页 10 项，用 `/efforts 2` 查看第二页。
- `/efforts refresh` 重新探测供应商，并在需要时重新下载公共目录。此操作会保存有明确依据的结果。
- `/efforts accept <确认码>` 采用列表中对应模型的协议推断。请复制建议下方的完整命令。每确认一个模型、变更设置或重启插件后，请重新发送 `/efforts` 获取当前确认码。推断可能被网关拒绝，确认前请核对供应商文档。切换 API 地址后需重新确认推断，确认前仍保留原有设置。

插件在启用和保存模型设置后自动扫描。命令由 DSH 在本地处理，探测只查询模型列表，不发送测试对话。

## 常见问题

**为什么显示「手动配置」，刷新也没有变化？**

插件会保护已有映射和显式的 `false`。1.0 版或其他插件写入的档位缺少来源记录，也按手动配置处理。要重新交给插件管理，请清除该模型的 `reasoningEfforts` 字段后保存。设置为 `false` 表示禁用推理。

**为什么供应商已经支持思考，仍然没有档位？**

`reasoning: true` 只能说明支持推理。若服务端未列出具体档位，请用 `/efforts refresh` 查看回退结果，并检查模型 ID、供应商默认强度和接口协议。列表请求失败时可在宿主日志中查看提示。

**怎样恢复原有设置？**

停用或卸载插件会保留已保存的档位。先用 `/efforts` 记录来源为「供应商」「models.dev」「知识库」或「协议推断 · 之前已确认」的模型。排除标有「未写入」「待确认」的建议，保留「手动配置」和「内置目录」项。然后停用插件。

用文本编辑器打开当前 DSH 配置目录中的 `cordis.patch.yml`。在 DSH 终端中可用 `printenv DSH_PROFILE_DIR` 查看目录。若当前配置由 DSH 主目录的同名文件覆盖，请以实际包含该模型设置的文件为准。编辑前先备份。找到 `llm-pi-ai` 下对应供应商及模型，仅删除自动写入的 `reasoningEfforts` 字段。显式模型位于 `providers.<供应商>.models`，继承目录的模型位于 `providers.<供应商>.modelOverrides.<模型 ID>`。请保留同一条目下的其他自定义字段。

## 数据与限制

- 自动写入结果的来源、供应商标识、档位和地址摘要保存在 DSH 本地 JSON 存储。后续有更高优先级数据时可自动更新。同一地址缺少高优先级信息时保留上次更可靠的结果。手动设置和自动值完全相同时无法辨别意图。
- 支持 OpenAI 兼容 `/models`、Anthropic `/v1/models` 和 Gemini 模型列表。使用配置的请求头和 `apiKeyEnv` 引用的凭据，不跟随重定向。仅查列表首屏，不接管 OAuth。明文 HTTP 地址会明文传输该供应商凭据。公共目录请求不携带模型名、供应商地址或密钥，成功缓存一小时。独立适配器及单独注册的供应商不在处理范围内。
- 可识别 `reasoning_options` 的 `effort.values`、`supported_reasoning_levels` 和 `reasoning_efforts` 等。支持 `off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`，`none` 映射到 `off`。网关别名和协议差异可能导致误匹配。插件只管理档位，不改协议兼容参数、输入模态或默认值。

## 开发与验证

在项目根目录执行。

```sh
npm test
npm pack
```

测试使用模拟响应和本地 HTTP 服务，无需生产 API 密钥。将 `DSH_INSTALL_DIR` 设为本机 `@deepseek-ai/dsh` 安装包的根目录即可运行两项集成测试，一项验证命令注册和 JSON 存储，另一项验证 pi-ai 适配器发送的实际参数。未设置时会跳过这两项。`npm pack` 生成的 `.tgz` 包由 Git 忽略。

`index.js` 负责宿主事件、配置保存和命令。`detect.js` 读取供应商列表和公共目录。`resolve.js` 按优先级查找档位，使用 `knowledge.json` 中的离线规则。测试集中在 `test/plugin.test.js`。

## 自动构建和发布

推送分支或提交 Pull Request 时，GitHub Actions 在 Node.js 22、24、26 上检查语法、测试并验证发布包。Node.js 22 仅运行独立测试。24 和 26 还会安装锁定的 DSH 测试依赖。运行 `node .github/pack.mjs` 可在本地 `dist/` 生成正式包及校验文件。

维护者推送与插件版本匹配的 `v主版本.次版本.修订号` 标签后，测试通过的同一个包会上传到 GitHub Releases、GitHub Packages 和 npmjs.org。GitHub Packages 使用 GitHub 自动提供的凭据。从 2.0.1 起，npm 发布由独立的 GitHub Actions 作业通过 [OIDC 可信发布](https://docs.npmjs.com/trusted-publishers/) 完成，并生成来源证明。该作业无需配置长期 npm 令牌。npm 端的可信发布者绑定到 `jimmypury/dsh-reasoning-effort-autodetect` 仓库的 `ci.yml` 工作流。

发布失败时，优先重跑原标签对应的 Actions 任务。手动运行 **CI and release → Run workflow** 时，可填写已有标签并勾选 `verify_only`，匿名下载并核对校验值。首次发布某个 npm 版本时，工作流提交必须与标签源码提交一致，以保证来源证明指向正确的提交。

## 许可证与致谢

本项目的原创部分采用 [MIT + NO CLAUDE（MITNC-1.0）](LICENSE) 源码公开许可，版权归 jimmypury 所有。协议第 2 条明确排除 Anthropic, PBC、其关联方及条款定义的相关主体和系统，包括为其利益运行的 Claude 和 Claude Code。独立用户为自身的非 Anthropic 目的使用工具，适用第 2(c) 条。该协议不属于 OSI 认可的开源许可。完整条款见 [LICENSE](LICENSE)，原文来自 [The Shop 的 v1.0 版本](https://github.com/the-shop/mitnc/blob/v1.0/LICENSE)。

内置的 65 条模型规则提取自 [dsh-better-reasoning-effort 0.5.5](https://www.npmjs.com/package/dsh-better-reasoning-effort/v/0.5.5) 的模型知识库，版权归 HaoyueQin 所有，保留原有的 [MIT 许可证](LICENSE.better-reasoning-effort)。无需安装该插件。
