# v2 多終端恢復通知與原資料夾驗收

使用者以「請開始執行」核准 v2。核准時 `main` 位於 `950f4d56a614bf2e0eed2916763eca77ad56f9b7`。當時的 `README.md`、`src/extension.ts`、`src/test/integration.ts`、`test/extension.test.cjs` 變更及 `PLAN.md`、`REVIEW.md` 均屬 v1。已驗證的 v1 差異 SHA-256 為 `cf9cf381ab021061d4acdacbe05630cda015be62878ac6ba6c777a0c99bb5810`。 [v1 交付審查](REVIEW.md)

v2 已完成一輪獨立唯讀複核，阻擋項目為 0。已確認目前工作樹與 v1 審查快照一致，VS Code 1.93 會比對通知文字，因此沿用終端編號足以區分同名終端。AC-03 的原資料夾證據仍待取得。

| 需求 | 驗收與工作 |
| --- | --- |
| REQ-02 多終端恢復通知（CR-001） | AC-04 → TASK-04、TASK-05 |
| REQ-01 原資料夾的 Codex 偵測 | AC-03 → TASK-06 |

## 核准內容

以 `950f4d5` 上已驗證的 v1 工作樹為基準，完成 Windows 多終端通知改善與原資料夾驗收。

- **TASK-04 · 通知修正**。將稽核日誌既有的編號分配整理為 `AuditLog.getTerminalId(terminal)`，讓稽核日誌、Windows 恢復通知和「等待 Shell Integration」的狀態列提示共用編號。通知以 `終端 #2` 這類編號標示來源。來源終端的自動核准仍開啟、擴充套件仍啟用時，按鈕才會打開原生選擇器。新終端預設 OFF。
- **TASK-05 · AC-04 回歸驗收**。測試兩個同名且缺少整合的終端，確認通知各自顯示與稽核日誌一致的編號。關閉第二個終端後，第一則通知仍可開啟選擇器，第二則按鈕失效，等待期間終端輸入為零。在隔離的 VS Code 1.93 使用 `-NoProfile` 實測兩則通知並存，並執行 `npm test` 及 VS Code 1.93、1.148 的整合測試。
- **TASK-06 · AC-03 現場驗收**。用候選建置從空白視窗開啟原資料夾。Auto-Accept 啟動後，新建標準 PowerShell 7，待整合就緒再執行 `codex`。確認 `shellIntegration.ready` 和 `session.started` 共用同一組 `runId`、`terminalId`。若由使用者提供日誌，須能對應原資料夾與候選建置。若整合仍未就緒，檢查生效的終端設定檔、啟動參數和 VS Code 終端日誌。更新交付審查，原資料夾證據不足時維持 `BLOCKED`。
