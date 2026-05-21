---
title: 本地大模型微调
description: SpringAI 知识技术专栏下的本地大模型微调分类，整理数据集准备、SFT、LoRA、QLoRA、PEFT、评估和部署。
date: 2026-05-21
tags:
  - 大模型微调
  - LoRA
  - QLoRA
  - PEFT
  - SFT
category: SpringAI 知识技术专栏/专题深化/本地大模型微调
---

# 本地大模型微调

本地大模型微调的目标不是让模型“学会所有新知识”。对企业应用来说，微调更适合让模型学会特定输出风格、任务格式、领域表达和工具使用习惯。知识更新通常优先用 RAG，行为模式和格式稳定性才考虑微调。

这一分类放在 `专题深化` 中，因为它比模型调用、Prompt、RAG 更靠后。建议先掌握 Spring AI 应用开发，再学习微调。

## 先判断是否真的需要微调

优先级建议：

```text
Prompt 优化
  -> Few-shot
  -> RAG
  -> Tool Calling
  -> 微调
```

适合微调：

- 固定格式输出总是不稳定。
- 领域术语表达方式很特殊。
- 希望模型学习某种客服、文案、报告风格。
- 希望模型更稳定地执行某类分类或抽取任务。
- 有足够高质量训练数据。

不适合微调：

- 只是想让模型知道最新文档。
- 数据量很少且质量不稳定。
- 业务规则经常变化。
- 想把权限、合规、安全规则交给模型记住。

## 常见微调方式

| 方式 | 特点 | 适合场景 |
| --- | --- | --- |
| Full Fine-tuning | 更新全部参数，资源消耗大 | 大团队、大算力、深度定制 |
| LoRA | 只训练低秩适配器，成本低 | 常见本地微调首选 |
| QLoRA | 量化基础模型 + LoRA，进一步降低显存 | 单卡或低资源训练 |
| SFT | 监督微调，让模型学习输入输出样例 | 指令跟随、格式输出、领域风格 |

入门建议从 SFT + LoRA / QLoRA 开始。

## 数据集格式

最常见的是指令数据：

```json
{
  "instruction": "请把下面的错误日志分类",
  "input": "NoSuchMethodError: org.springframework.ai...",
  "output": "依赖版本冲突"
}
```

也可以使用对话格式：

```json
{
  "messages": [
    {
      "role": "system",
      "content": "你是 Java 错误分析助手。"
    },
    {
      "role": "user",
      "content": "NoSuchMethodError 应该怎么排查？"
    },
    {
      "role": "assistant",
      "content": "优先检查依赖版本冲突，并使用 mvn dependency:tree..."
    }
  ]
}
```

数据质量比数量更重要。几十条高质量样例往往比几千条脏数据更有价值。

## LoRA 微调示例

下面是一个 Hugging Face PEFT 风格的简化示例，用于理解流程：

```python
from datasets import load_dataset
from peft import LoraConfig
from transformers import AutoModelForCausalLM, AutoTokenizer
from trl import SFTTrainer, SFTConfig

model_name = "Qwen/Qwen2.5-7B-Instruct"

tokenizer = AutoTokenizer.from_pretrained(model_name)
model = AutoModelForCausalLM.from_pretrained(
    model_name,
    device_map="auto"
)

dataset = load_dataset("json", data_files="train.jsonl", split="train")

peft_config = LoraConfig(
    r=16,
    lora_alpha=32,
    lora_dropout=0.05,
    target_modules=["q_proj", "v_proj"],
    task_type="CAUSAL_LM"
)

training_args = SFTConfig(
    output_dir="./outputs/java-error-assistant",
    num_train_epochs=3,
    per_device_train_batch_size=1,
    gradient_accumulation_steps=8,
    learning_rate=2e-4,
    logging_steps=10,
    save_steps=100
)

trainer = SFTTrainer(
    model=model,
    args=training_args,
    train_dataset=dataset,
    peft_config=peft_config,
    processing_class=tokenizer
)

trainer.train()
trainer.save_model("./outputs/java-error-assistant-lora")
```

这个示例用于说明关键组件：基础模型、数据集、LoRA 配置、训练参数、保存适配器。实际训练时要根据模型、显存和数据格式调整。

## 评估微调效果

微调不能只看训练 loss。

建议准备评测集：

- 正常样例。
- 边界样例。
- 模糊输入。
- 错误输入。
- 安全拒答样例。
- 真实线上问题。

评估维度：

- 输出格式是否稳定。
- 领域术语是否准确。
- 是否减少幻觉。
- 是否过拟合训练样例。
- 是否仍能处理通用问题。
- 响应长度和风格是否符合预期。

## 微调后的部署

常见路径：

```text
基础模型
  + LoRA Adapter
  -> 合并权重或动态加载
  -> 量化
  -> Ollama / vLLM / Transformers 服务
  -> Spring Boot / Spring AI 调用
```

如果部署到 Ollama，通常需要转换或打包成它支持的模型格式。不同模型和工具链的转换方式不同，建议单独写文章记录。

## 和 RAG 的关系

一个实用判断：

- 需要模型知道新知识：优先 RAG。
- 需要模型按固定风格回答：考虑微调。
- 需要模型调用业务系统：使用 Tool Calling。
- 需要模型解决权限问题：后端代码控制，不靠微调。

很多企业应用会组合使用：

```text
微调模型负责稳定风格
RAG 负责提供最新知识
Tool Calling 负责实时业务数据
```

## 常见误区

- 想用微调替代知识库。
- 训练数据没有清洗，导致模型学坏。
- 没有评测集，只凭主观感觉判断效果。
- 微调后不记录数据版本和模型版本。
- 把权限、安全、合规规则交给模型记忆。
- 忽略显存、训练时间和部署成本。

## 后续深化选题

- 本地大模型微调前需要准备什么。
- LoRA 和 QLoRA 入门。
- 如何制作高质量 SFT 数据集。
- 微调模型如何评估效果。
- 微调模型如何部署到本地推理服务。
- RAG 和微调怎么选择。

## 参考资料

- [Hugging Face PEFT LoRA](https://huggingface.co/docs/peft/developer_guides/lora)
- [Hugging Face TRL SFT Trainer](https://huggingface.co/docs/trl/main/sft_trainer)
