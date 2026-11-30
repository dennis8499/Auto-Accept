# 修復開啟資料夾後的 Codex 偵測 v1

使用者以「請開始執行」核准計畫 v1。核准時 `main` 位於 `950f4d56a614bf2e0eed2916763eca77ad56f9b7`，工作樹乾淨。本次檔案變更均以該版本為基準。

## 審查發現

VS Code 1.93 支援計畫使用的原生終端設定檔選擇器。隔離測試已確認，帶 `-NoProfile` 的設定檔可重現相同症狀，同一資料夾改用標準 PowerShell 7 設定檔後可恢復整合。原資料夾實際使用的設定檔與注入失敗原因仍待 AC-03 驗證。 [VS Code 1.93 原始碼](https://github.com/microsoft/vscode/blob/1.93.0/src/vs/workbench/contrib/terminal/browser/terminalActions.ts#L1704-L1713)

| 需求 | 工作與驗收 |
|---|---|
| **REQ-01** 開啟資料夾後，在 PowerShell 7 恢復 Codex 偵測 | TASK-01 至 TASK-03 → AC-01、AC-03 |
| **REQ-02** 顯示等待原因、提供恢復入口，並由使用者逐一開啟終端的自動核准 | TASK-01、TASK-03 → AC-02 |

## 實作

修復 Windows 上「空白視窗 → 開啟資料夾 → 新建 PowerShell 7 → 執行 Codex」的偵測流程。Git 基準為 `950f4d5`，最低支援 VS Code 1.93。

1. **TASK-01** 在 `src/extension.ts` 區分「等待 Shell Integration」和「等待 Codex」。在 Windows 的等待通知加入「選擇終端設定檔」。來源終端仍開啟自動核准且擴充套件仍啟用時，按鈕會開啟 VS Code 原生選擇器。若選擇器開啟失敗，提示使用終端下拉選單。新終端預設 OFF，手動開啟且接上 Codex 輸出後顯示 ON。
2. **TASK-02** 更新 `README.md`，說明兩種等待狀態、如何檢查工作區生效的設定檔與啟動參數，以及如何在標準 PowerShell 7 終端重新執行 `codex`。
3. **TASK-03** 補齊下列驗收，並執行 `npm test` 與 `npm run test:integration`。現有基準為 138 項測試通過。

## 驗收

- **AC-01** 在隔離視窗重跑開啟資料夾流程。使用受控的 `-NoProfile` 設定檔時顯示「等待 Shell Integration」。改用標準 PowerShell 7 後，能接上新的 Codex 測試工作階段。
- **AC-02** 驗證等待期間終端輸入為零，涵蓋選擇器取消及來源終端關閉後的通知。新終端手動開啟後只送出一次測試核准。
- **AC-03** 在原資料夾的同一個新 PowerShell 7 終端，確認稽核日誌出現 `shellIntegration.ready` 與 `session.started`。若標準設定檔仍缺整合，以 VS Code 終端日誌追查，實際恢復維持待驗證。
