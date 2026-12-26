# 本机推理模型

公式识别使用 [RapidAI/RapidLaTeXOCR](https://github.com/RapidAI/RapidLaTeXOCR) 发布的编码器、解码器、尺寸模型和词表。模型取自 v0.0.0，保留 [MIT 许可](rapid-license.txt)。原始研究项目为 [LaTeX-OCR](https://github.com/lukas-blecher/LaTeX-OCR)。

教材检索使用 [paraphrase-multilingual-MiniLM-L12-v2](https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2) 的 [Xenova ONNX 量化版本](https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2)。权重和词表版本为 `2c4055b12046f11709e9df2c122e59ffbdc2f900`，使用 [Apache License 2.0](../LICENSE)。模型由上游转换和量化，应用未再训练。

模型文件由构建者执行 `npm run models:prepare` 获取。打包前可以用 `npm run models:prepare -- --check` 离线核验。应用只从本机读取这些文件。
