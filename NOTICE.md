# 授權與來源

## 模型（`models/`）

模型權重以 **CC BY-NC-SA 4.0**（<https://creativecommons.org/licenses/by-nc-sa/4.0/deed.zh-hant>）提供：要標示來源、只能非商業使用、修改後要用相同方式分享。

| 檔案 | 內容 | 來源與修改 |
|---|---|---|
| `enc_int8.onnx` | 20 層編碼器 | 取自 [Paraformer-streaming](https://huggingface.co/funasr/paraformer-zh-streaming)（FunASR）前 20 層，用耳語資料微調並壓成 int8 |
| `ctx_int8.onnx` | ctx1 編碼器 | 取自 [MeanVC2](https://github.com/ASLP-lab/MeanVC2) 的 Fast-U2++ 編碼器，用耳語資料微調並壓成 int8 |
| `dit_f32.onnx` | 聲音轉換模型（配 20 層） | MeanVC2 原模型，和用耳語資料微調過的版本各取一半混合，再轉換格式 |
| `dit_ctx_f32.onnx` | 聲音轉換模型（配 ctx1） | MeanVC2 原模型，只轉換格式 |
| `voc_f32.onnx` | 波形模型 | MeanVC2 使用的 Vocos，只轉換格式 |
| `spk_int8.onnx` | 聲紋模型 | 取自 MeanVC2 使用的 WavLM-large 聲紋模型前 6 層，重新訓練並壓成 int8 |
| `voice_a.bin`、`voice_b.bin` | 預設聲音 | 多位語者聲紋的平均 |

訓練資料：**AISHELL6-Whisper**，CC BY-NC-SA 4.0，<https://zutm.github.io/AISHELL6-Whisper>。
Cancan Li 等人，*AISHELL6-whisper: A Chinese Mandarin Audio-visual Whisper Speech Dataset with Speech Recognition Baselines*，arXiv:2509.23833。

這個專案不包含資料集的錄音。各原始模型仍適用它們自己的授權（MeanVC2 為 Apache License 2.0）。

## 程式

- 網頁程式（`*.js`、`*.html`、`*.css`、`serve.py`）：Apache License 2.0。即時轉換流程依 MeanVC2 改寫。
- `lib/`：[ONNX Runtime Web](https://github.com/microsoft/onnxruntime) 1.20.1，MIT License，Copyright (c) Microsoft Corporation，未修改。

這個專案和上述單位沒有隸屬或合作關係。
