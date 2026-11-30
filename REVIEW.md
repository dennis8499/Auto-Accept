# PowerShell 7 恢復流程交付審查

**BLOCKED**。三項必要驗收已通過兩項。AC-03 仍缺少原資料夾實測證據。

## 審查基準

- 核准計畫 v1，Git 基準為 `950f4d56a614bf2e0eed2916763eca77ad56f9b7`。 [PLAN.md](PLAN.md)
- 審查範圍為 `README.md`、`src/extension.ts`、`src/test/integration.ts`、`test/extension.test.cjs`。
- 本次由兩位獨立唯讀審查者複核一輪，核對前兩輪的交付紀錄。缺陷審查採 `delivery-review` 的獨立審查方式，可用技能清單未提供 `$review-agent`。
- 候選差異的 SHA-256 為 `cf9cf381ab021061d4acdacbe05630cda015be62878ac6ba6c777a0c99bb5810`。

## 必要需求與驗收

| 項目 | 結果 | 實作與驗證證據 |
| --- | --- | --- |
| REQ-01 | PARTIAL | 隔離的 PowerShell 7 恢復流程已驗證，原資料夾待 AC-03 |
| REQ-02 | PASS | 等待原因與恢復入口可辨識，替換終端預設 OFF，手動開啟後才送出核准 |
| TASK-01 | PASS | 已區分等待狀態、接上原生設定檔選擇器，並驗證來源終端關閉及停用時的防護。[extension.ts](src/extension.ts#L40) · [通知測試](test/extension.test.cjs#L323) |
| TASK-02 | PASS | 已說明等待狀態、有效終端設定檔和恢復步驟。[README.md](README.md#L76) |
| TASK-03 | PARTIAL | 單元、整合與隔離驗收均通過，AC-03 的原資料夾驗收待補 |
| AC-01 | PASS | VS Code 1.93 從空白視窗開啟資料夾，使用受控 `-NoProfile` 時顯示等待整合，選取標準 PowerShell 7 後偵測到 Codex 測試工作階段。[隔離驗收紀錄](.cache/pwsh-recovery-pYx1ea/results.json) |
| AC-02 | PASS | 原終端收到零輸入，原生選擇器可取消。來源終端關閉後的通知防護有單元測試。新終端手動開啟後只送出一次 `y`。[取消案例](.cache/pwsh-recovery-Rg6MNr/results.json) · [通知生命週期測試](test/extension.test.cjs#L353) |
| AC-03 | BLOCKED | 原資料夾路徑待提供，尚未取得該資料夾同一個新 PowerShell 7 終端的 `shellIntegration.ready` 與 `session.started`。最近八個預設 VS Code 日誌目錄找到的 Auto-Accept 日誌為零份 |

## 審查發現

| ID | 等級與關聯 | 狀態 | 證據與影響 |
| --- | --- | --- | --- |
| EX-001 | P2 · TASK-03 | VERIFIED | 首輪發現 CMD 測試在結果檔寫完前解析 JSON，當時阻擋整合驗證。現已等待同一終端關閉再讀取，兩版整合均重跑通過。[integration.ts](src/test/integration.ts#L134) |
| CR-001 | P3 · REQ-02 | DEFERRED | 本輪確認的非阻擋問題。兩個終端都在等待整合時，VS Code 1.93 會用新的恢復通知取代相同的舊通知。若關閉較新的來源終端，點擊該通知會被關閉防護擋下，較早的終端可從終端下拉選擇設定檔。[extension.ts](src/extension.ts#L156) |

CR-001 的比對依據是本機 VS Code 1.93 通知模型的 `addNotification` 與 `equals`。相同來源、訊息和主要動作會被視為同一則通知。可用能區別同名終端的來源資訊讓兩則通知各自顯示。 [擴充套件動作編號](https://github.com/microsoft/vscode/blob/1.93.0/src/vs/workbench/api/common/extHostMessageService.ts#L29-L67) · [VS Code 通知動作及來源](https://github.com/microsoft/vscode/blob/1.93.0/src/vs/workbench/api/browser/mainThreadMessageService.ts#L43-L88)

## 執行紀錄

| 檢查 | 結果 |
| --- | --- |
| `npm test` | 退出碼 0，TypeScript 編譯通過，145 項測試通過 |
| `npm run test:integration` · VS Code 1.93.0 | 退出碼 0，48 項不重複檢查通過。[整合紀錄](.cache/integration/delivery-review-1.93-results.txt) |
| `npm run test:integration` · VS Code 1.148.0 | 退出碼 0，48 項不重複檢查通過。[整合紀錄](.cache/integration/delivery-review-installed-results.txt) |
| VSIX 檔案驗證 | 退出碼 0，六個產品模組在目前編譯輸出、VSIX 和隔離視窗實測副本逐位元組相符。SHA-256 為 `03c21bb3505f3721d5cf1edcb001d4574cc0d3be946eadf7a889bac2b3663fee`。[本機 VSIX](.cache/release/pwsh-recovery/codex-auto-accept-0.1.4.vsix) |
| `git diff --check` | 退出碼 0 |

兩版整合使用隔離測試 fixture，已登入 CLI 的選用測試 `live-codex-cli` 未執行。完成 AC-03 需要當初出問題的資料夾，或能對應該資料夾同一個新終端的兩筆稽核事件。
