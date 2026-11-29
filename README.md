# github-ai-fix-bot

Issue・DependabotアラートをAIで調査し、結果のコメントや修正PRを作るGitHub Botです。各リポジトリで自分のAIキーを使います。

## 導入

対象リポジトリ内で実行し、表示される日本語の質問に答えてください（git・curl・bash・Node.js 22以上・GitHub CLIが必要）。

```sh
gh auth login
curl -fsSL https://raw.githubusercontent.com/hrmcngs/github-ai-fix-bot/main/install.sh | bash -s -- --setup
```

AI選択・開始方法・private送信許可・PR作成許可を質問に答えて設定します。更新用のApp作成・秘密鍵・トークン登録は不要です。APIキーはシェルに入力せず、表示された導入先のGitHub Secrets画面で登録します。登録済みのキーは変更しません。既存設定も `--setup` では選択した内容に変更します。

最後に `git diff` を確認し、BotファイルをPRでデフォルトブランチへ取り込めば完了です。設定時にプロジェクトのコードやテストは実行しません。`npm test` がない場合は調査のみ有効にします。

既に導入済みなら `--upgrade --setup` を指定します。手動設定・必要なSecret名は[詳細ガイド](docs/guide.md#aiを選ぶ)を参照してください。

## セキュリティ修正PR

導入時、`gh` がログイン済みで導入先の管理者権限があれば、Dependabot alertsとsecurity updatesを有効にします。以後、修正可能な脆弱性が見つかるとDependabotがPRを自動作成します。AIキーは不要です。CIと差分を確認してマージしてください。

設定できなかった場合は導入ログの設定画面を開き、Dependency graph・Dependabot alerts・Dependabot security updatesを有効にします。設定を変更したくない場合はインストール時に `--skip-security-updates` を指定します。

## 使い方

### Issueからセキュリティ監査

Issue本文に「このrepoのセキュリティーの監査をして」と書き、コメントで `/ai-fix` を送ります。説明文の最後の行に `/ai-fix` を書く形でも実行できます。同梱のセキュリティ指針で調査し、検証できた修正は修正PR、それ以外は監査レポートPRを作ってIssueへリンクを返します。

自動セキュリティ監査を有効にすると、書き込み権限のある利用者がこの監査Issueを作成した時点でも起動します。

### 自動セキュリティ監査PR

セットアップで「自動セキュリティ監査PR」を有効にすると、各導入先のデフォルトブランチ更新時と毎日、同梱のセキュリティ指針で許可パスを監査します。検証に成功した案は修正PR、それ以外は監査レポートPRを作ります。同じ資料の監査PRは再作成しません。

既存導入先はActions定義も更新したうえで、`config.json`へ `"securityAudit": { "enabled": true }` を追加して取り込みます。AIキー・利用枠とPR作成許可が必要です。初期状態は無効で、自動マージしません。[対象範囲と制約](docs/guide.md#自動セキュリティ監査pr)

write権限以上の利用者がIssueへ新しいコメントを投稿します。

| コメント | 動作 |
| --- | --- |
| `/ai-investigate` | 調査結果をコメント |
| `/ai-report-pr` | 調査結果をMarkdownのPRにし、Issueへリンクを返信 |
| `/ai-review`（PRに投稿） | 差分をレビューして指摘をコメント |
| `/ai-fix` | コード修正を検証し、成功時にPRを作成してリンクを返信 |

同じIssue・PRへの連続した `/ai-fix` は1件ずつ処理し、最大100件を待機させます。

PRに `/ai-fix` とコメントすると、競合の統合案を作成・検証します。既存JavaScript・Markdownの変更3ファイルまでに対応します。同じリポジトリなら元PRへ追加、forkなら別PRで提案します。[対応範囲](docs/guide.md#prの競合修正とラベル作成)

必要なラベルは導入時に自動作成します（ログイン済みの `gh` と権限が必要）。自動マージの有効化は別の設定です。

`ai-fix` ラベルでも修正を開始できます（`fix.enabled: true` が必要）。調査ラベル・定期調査は `mode: automatic` で有効になります。

`/ai-review --ai all` で複数AIによるレビューもできます。Actionsの **AI PR review** からPR番号を指定しても起動できます。

**PRの自動レビュー：** セットアップで有効にするか、設定に `"autoReview": { "enabled": true }` を追加すると、同じリポジトリのPR作成・追加コミット時にスキルの観点で修正案をコメントします。AIキーと起動者のwrite以上の権限が必要です。同じ差分の成功済みレビューは省略し、コード変更・承認・自動マージは行いません。既存導入先はActions定義の更新も必要です。[詳細](docs/guide.md#prの自動レビュー)

AIはActionsの `ai` 欄で選ぶか、`/ai-fix --ai claude` のように指定します。`--ai all` は登録済みAIの案をまとめます（最大4回のAPI利用・回答を統合担当AIへ送信）。調査・調査PR・PR競合修正でも使えます。

**全件実行：** Actionsの **AI investigation** または **AI fix → Run workflow** で、番号を空欄にします。Dependabotは調査のみ対応します。 調査の `target=all` でDependabot一覧を取得できない場合は、未調査の警告を残してIssueだけを続行します。

Issue本文を更新すると古いBot PRを閉じます。再実行時に旧PRを参照したい場合は `--reference`、参照しない場合は `--no-reference` を `/ai-fix` または `/ai-report-pr` に付けます。

## Botの更新

**本体へのpushから全導入先へ届ける：** [本体管理者がGitHub Appを一度設定](docs/push-updates.md)すると、本体のmainへのpushから、Appを入れた各導入先へ更新PRを自動作成します。導入者はApp作成・秘密鍵の管理をせず、用意されたAppのインストールを許可するだけです。AI・外部サーバー不要で、Actions定義もPRに含められます。

手動で更新する場合：

```sh
curl -fsSL https://raw.githubusercontent.com/hrmcngs/github-ai-fix-bot/main/install.sh | bash -s -- --upgrade
```

設定を保持し、置き換えるBotファイルをバックアップします。差分を確認して取り込んでください。

**追加設定なしの更新確認：** 導入先のデフォルトブランチへのコミット時と5分ごとにBot本体の更新を確認し、新版があればPRを作ります。更新用のApp・秘密鍵・追加Secret・AIキーは不要です。PR作成許可はセットアップで設定できます。こちらの方式は導入先へのコミットが起点で、本体へのpushを各導入先へ通知する方式とは異なります。

定期確認方式ではActions定義は手動更新です。必要なファイルを更新PRに記載します。導入先のActionsから全体更新を手動起動する場合は、追加トークンと `scope=full` が必要です。[更新の詳細](docs/guide.md#bot自体の更新pr)

**更新の配送テスト：** Bot本体のリポジトリで **Actions → Bot test update → Run workflow** を実行すると、コメント1行だけのテスト更新PRを作ります。マージ後、導入先の定期実行で更新PRが届くか確認できます。AIキー不要です。

## 削除

対象リポジトリ内で実行します（Node.jsが必要）。Botの導入記録にあるファイルと設定をバックアップして削除します。

```sh
curl -fsSL https://raw.githubusercontent.com/hrmcngs/github-ai-fix-bot/main/install.sh | bash -s -- --uninstall
```

`git diff` を確認し、削除をコミットしてください。Secrets・ラベル・レポート・Dependabot設定は残ります。

## 注意点

- APIキーはSecretsにだけ保存してください。東京都AIの一時キーは期限切れ時に更新し、新しい実行を開始します。
- コード修正は既存JavaScriptの限定的な変更が対象です。確信が低い場合や検証失敗時は修正PRを作りません。
- PRは人間がレビューします。自動マージには別途、専用ラベル・承認・保護ルールが必要です。
- 失敗理由はIssueへの返信またはActionsのSummaryで確認できます。

[詳細設定・権限・制約・トラブル対応](docs/guide.md)

更新PRのタイトルには配布元コミットの件名、本文にはコミットメッセージ全文とリンクを転記します。AIによる要約はしません。
