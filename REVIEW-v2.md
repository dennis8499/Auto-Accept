# v2 多終端恢復通知交付審查

**BLOCKED**。v2 的兩項必要驗收中，AC-04 已通過。AC-03 尚缺原資料夾的實測證據。

## 基準與審查

- 以核准計畫 v2、`950f4d56a614bf2e0eed2916763eca77ad56f9b7` 及已驗證的 v1 工作樹為基準。 [核准計畫](PLAN-v2.md) · [v1 審查](REVIEW.md)
- v2 實作範圍為 `src/auditLog.ts`、`src/extension.ts` 和 `test/extension.test.cjs` 的新增終端通知案例。候選差異 SHA-256 為 `7ccebeef1d342e8176e2307bb19944cc328d17b332ec9b968093293cb817814b`。
- 實作後的首輪由兩位獨立唯讀審查者分別完成履約與缺陷審查。缺陷審查採 `delivery-review` 的獨立審查方式，可用技能未提供 `$review-agent`。

## 必要需求與驗收

| 項目 | 結果 | 證據 |
| --- | --- | --- |
| REQ-02、TASK-04 | PASS | 日誌、Windows 恢復通知與等待整合時的狀態列提示共用同一個終端編號。按鈕以來源終端的開關狀態判定。[auditLog.ts](src/auditLog.ts#L27) · [extension.ts](src/extension.ts#L62) |
| TASK-05、AC-04 | PASS | `same-name terminals keep distinct recovery notifications after one closes` 驗證編號一致、舊編號可重用、關閉第二個終端及零輸入。在隔離的 VS Code 1.93 通知中心也確認兩則通知並存。關閉 #2 後，#1 仍可開原生選擇器。兩個等待終端均收到零輸入，替換終端預設 OFF，手動開啟後只收到一次 `y`。 [單元測試](test/extension.test.cjs#L364) · [原生驗收紀錄](.cache/pwsh-recovery-v2-Zj1SY3/results.json) |
| REQ-01、TASK-06、AC-03 | BLOCKED | 隔離 Windows PowerShell 7 流程已驗證。現場進度見下方「AC-03 現場驗收（修訂 1）」 |

## 審查發現

| ID | 等級與關聯 | 狀態 | 處理與驗證 |
| --- | --- | --- | --- |
| CR-001 | P3 · REQ-02、AC-04 | VERIFIED | 首見於 v1。依來源終端編號區別原生通知文字，v2 首輪驗證同名終端的兩則通知可並存，較新終端關閉後較早通知仍可開啟選擇器。[原生驗收紀錄](.cache/pwsh-recovery-v2-Zj1SY3/results.json) |
| EX-001 | P2 · TASK-03 | VERIFIED | 首見於 v1。先等待 CMD 終端關閉再解析結果檔的修正已再次通過兩版整合測試。[integration.ts](src/test/integration.ts#L134) |

v2 獨立審查的新增缺陷為 0 項。

## 測試與交付檔

| 檢查 | 結果 |
| --- | --- |
| `npm test` | 退出碼 0，146 項測試通過。新增的同名通知案例執行於 v1 編譯輸出時，因缺少狀態列終端編號而如預期失敗 |
| VS Code 1.93.0 `npm run test:integration` | 退出碼 0，48 項不重複檢查通過。[整合紀錄](.cache/integration/pwsh-recovery-v2-1.93-results.txt) |
| VS Code 1.148.0 `npm run test:integration` | 退出碼 0，48 項不重複檢查通過。[整合紀錄](.cache/integration/pwsh-recovery-v2-1.148-results.txt) |
| `node .cache/pwsh-recovery-v2-smoke.cjs` | 最終退出碼 0。已修正自動化腳本的中文字元傳遞與通知中心焦點同步，再以候選建置重跑。[驗收結果](.cache/pwsh-recovery-v2-Zj1SY3/results.json) |
| VSIX | 套件驗證退出碼 0。六個模組與目前編譯輸出及原生驗收副本逐位元組相符。SHA-256 為 `50948f8851a7ec2d57a06fbada6642c6597f823c9c89f47c9ae64e385abbac15`。[本機 v2 VSIX](.cache/release/pwsh-recovery-v2/codex-auto-accept-0.1.4.vsix) |
| `git diff --check` | 退出碼 0 |

兩版整合使用隔離測試 fixture，已登入 CLI 的選用測試 `live-codex-cli` 未執行。

## 第 2 輪複核

**BLOCKED**。兩位獨立審查者依核准的 v2 複核目前候選。已確認差異與 VSIX 的 SHA-256 符合上述紀錄。VSIX、目前編譯輸出與原生驗收副本的六個產品模組逐位元組相符。

- **REQ-02、TASK-04、TASK-05、AC-04 通過**。同名終端各收到一則可辨認的通知，等待期間各收到零輸入。關閉第二個終端後，第一則通知仍可開啟選擇器，新終端手動啟用後只收到一次 `y`。 [原生驗收紀錄](.cache/pwsh-recovery-v2-Zj1SY3/results.json)
- **REQ-01、TASK-06、AC-03 待驗證**。最近八個預設 VS Code 日誌目錄找到的 Auto-Accept 日誌為零份。需取得原資料夾路徑，或該處的 v2 候選建置在同一個 `runId`、`terminalId` 產生的 `shellIntegration.ready` 與 `session.started`。
- **CR-001、EX-001 維持 VERIFIED**，本輪新增缺陷為 0 項。

| 本輪驗證 | 結果 |
| --- | --- |
| `npm test` | 退出碼 0，146 項通過 |
| VS Code 1.93.0 `npm run test:integration` | 退出碼 0，48 項不重複檢查通過。 [報告](.cache/integration/delivery-review-v2-1.93-results.txt) |
| VS Code 1.148.0 `npm run test:integration` | 退出碼 0，48 項不重複檢查通過。 [報告](.cache/integration/delivery-review-v2-1.148-results.txt) |
| VSIX 內容驗證 | 退出碼 0。 [本機 v2 VSIX](.cache/release/pwsh-recovery-v2/codex-auto-accept-0.1.4.vsix) |

兩版整合皆保留實測日誌，選用的 `live-codex-cli` 各記為 `NOT RUN`。

## AC-03 現場驗收（修訂 1）

已核對 v2 VSIX 和工作樹差異的 SHA-256，均與審查紀錄一致。VSIX 內六個編譯模組與目前的編譯輸出逐位元組相符。

已查詢本機預設 VS Code 的 21 個日誌目錄，未找到 Auto-Accept 驗收日誌。現場驗收待確認原資料夾路徑及 VS Code 設定檔。完成條件是在原設定檔使用 v2 VSIX 從空白視窗開啟原資料夾，於保持 OFF 的同一個新 PowerShell 7 終端依序取得 `shellIntegration.ready` 和 `session.started`，且兩筆共用 `runId` 與 `terminalId`。
