# 沿用 v2 的工作區 PowerShell 7 恢復方案（修訂 1）

使用者在兩輪獨立唯讀審查通過後，以「請開始實作」核准修訂 1。Git 基準為 `950f4d56a614bf2e0eed2916763eca77ad56f9b7`。核准時，`README.md`、`src/auditLog.ts`、`src/extension.ts`、`src/test/integration.ts` 和 `test/extension.test.cjs` 的既有變更，以及 v1、v2 的計畫與審查紀錄，均屬先前工作。

## 目標與範圍

從空白 VS Code 視窗開啟 Windows 本機已受信任的單一資料夾後，讓 Auto-Accept 偵測新 PowerShell 7 終端中的 Codex。兩版隔離實測都確認，帶 `-NoProfile` 可觸發相同症狀，只帶 `-NoLogo` 可恢復偵測。沿用已審查的 v2 VSIX，實作範圍是可重現資料夾的終端設定與驗收。原資料夾的 AC-03／TASK-06 仍缺現場證據。 [v2 候選套件](.cache/release/pwsh-recovery-v2/codex-auto-accept-0.1.4.vsix) · [1.93.0 實測](.cache/pwsh-codex-repro-Pcwg38/results.json) · [1.148.0 實測](.cache/pwsh-codex-repro-ZmT9zS/results.json) · [原資料夾驗收](REVIEW-v2.md)

`REQ-01 → AC-05 → TASK-07、TASK-08`。沿用既有 AC-01 隔離重現與恢復紀錄。 [v1 驗收](REVIEW.md)

## TASK-07 · 立即恢復

1. 確認 v2 已啟用，先將「輸出 → Codex Auto-Accept」的日誌等級設為 `Info`，再建立驗收終端。若終端已先開啟，另建一個新終端。
2. 從 v2 的「選擇終端設定檔」通知或終端 `+` 旁的下拉選單開啟標準 PowerShell 7。保持自動核准 `OFF`，用 `$PSVersionTable.PSVersion.Major` 確認主版本為 `7`。若選單無可用設定檔，採用 TASK-08 的完整路徑設定。
3. 看到新終端的 `shellIntegration.ready` 後，在同一終端執行 `codex`。確認 `session.started` 與就緒事件共用 `runId` 和 `terminalId`。

## TASK-08 · 設為該資料夾的預設

將以下欄位合併到該資料夾的 `.vscode/settings.json`。若 `PowerShell 7 (Codex)` 已有同名設定檔，選用未使用的名稱，並同步更新 `defaultProfile.windows`。 [VS Code 終端設定檔](https://code.visualstudio.com/docs/terminal/profiles#_configuring-profiles)

```json
{
  "terminal.integrated.profiles.windows": {
    "PowerShell 7 (Codex)": {
      "source": "PowerShell",
      "args": ["-NoLogo"]
    }
  },
  "terminal.integrated.defaultProfile.windows": "PowerShell 7 (Codex)",
  "terminal.integrated.shellIntegration.enabled": true
}
```

若自動偵測失敗，或新終端顯示其他 PowerShell 主版本，將新設定檔的 `source` 換成 `path`，填入本機已知可用的 `pwsh.exe` 完整路徑，再開新終端驗證。

## AC-05 · 驗收工作區預設終端

- 在 VS Code 1.93.0 和 1.148.0 的隔離環境，使用同一份 v2 VSIX 與自建的受信任資料夾。以既有 `-NoProfile` 紀錄為負向基線。兩版各從空白視窗開啟已合併設定的資料夾，先設 `Info`，再直接按 `+` 建立預設終端。記錄採用 `source` 或 `path`、PowerShell 主版本為 `7`，以及自動核准為 `OFF`。
- 看到 `shellIntegration.ready` 後，在同一終端執行既有的 `codex.ps1` 測試程式，傳入隔離目錄中新標記檔的路徑。兩版均須產生標記檔與 `session.started`，且就緒事件在前、兩筆共用 `runId` 和 `terminalId`。 [既有測試程式](.cache/pwsh-codex-repro-Pcwg38/codex.ps1)
- 缺少就緒事件時，核對日誌等級、實際設定檔與啟動參數、生效的 Shell Integration 設定，以及終端分頁的整合狀態。遇到 Restricted Mode 時，記錄受影響的設定或終端行為，該次列為待驗證。
