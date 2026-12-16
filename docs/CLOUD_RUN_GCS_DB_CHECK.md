# CLOUD_RUN_GCS_DB_CHECK

## Environment identity / portal switch

- [ ] 本番 Cloud Run は `APP_ENV=production`
- [ ] テスト Cloud Run は `APP_ENV=test`
- [ ] 本番 Cloud Run の `OTHER_ENVIRONMENT_URL` は `https://kanade-orchestra-test-apmcj4meeq-dt.a.run.app`
- [ ] テスト Cloud Run の `OTHER_ENVIRONMENT_URL` は `https://kanade-orchestra-apmcj4meeq-dt.a.run.app`
- [ ] 本番の画面名称・ブラウザタイトルは従来の `{団体略称}ポータル`
- [ ] テストの画面名称・ブラウザタイトルは `{団体略称}ポータル(テスト環境)`
- [ ] 本番の管理者メニューには「テスト環境を開く」だけが表示される
- [ ] テストの管理者メニューには「本番環境を開く」だけが表示される
- [ ] 一般団員には環境切替リンクが表示されない

最終更新: 2026-07-02

本番/検証環境で Cloud Run・GCS・DB 設定を確認するための運用ドキュメント。

## 1. Cloud Run 環境変数チェック

- [ ] `DATABASE_URL`
- [ ] `DATA_BACKEND`
- [ ] `LOCAL_JSON_FALLBACK_ENABLED`
- [ ] `GCS_BUCKET`
- [ ] `CORS_ORIGINS`
- [ ] `GOOGLE_CLOUD_PROJECT`
- [ ] `PORT`
- [ ] `GIT_SHA`
- [ ] `BUILD_TIMESTAMP`
- [ ] `IMAGE_URI`
- [ ] `IMAGE_DIGEST`
- [ ] `CLOUD_RUN_SERVICE`
- [ ] `DIAGNOSTIC_CONFIG_ENABLED`
- [ ] `DIAGNOSTIC_CONFIG_REQUIRE_ADMIN`
- [ ] `DIAGNOSTIC_CONFIG_VERBOSE`
以下はテスト環境で本番リリースボタンを有効にする場合のみ確認する。

- [ ] `PRODUCTION_OPERATION_EXECUTOR=github-actions`
- [ ] `GITHUB_REPOSITORY`
- [ ] `GITHUB_ACTIONS_TOKEN`
- [ ] `PROMOTE_PRODUCTION_WORKFLOW`
- [ ] `PROMOTE_PRODUCTION_REF`

確認メモ:

- サービス名:
- リビジョン:
- 確認日時:

## 2. `.env.example` 対応確認

- [ ] `.env.example` のキーと Cloud Run 設定の対応を確認した
- [ ] 開発専用値が本番に混入していない
- [ ] 秘密情報がリポジトリに含まれていない

## 3. CORS 設定

- [ ] 本番 URL のみ許可されている
- [ ] `*` の無制限許可をしていない
- [ ] preflight 応答が想定通り

## 4. DATABASE_URL / DB 接続

- [ ] `DATABASE_URL` が本番 DB を指している
- [ ] Cloud Run から DB 接続できる
- [ ] 主要 API 呼び出しで DB エラーがない
- [ ] マイグレーション017（チューナーの練習要約）適用後、システム管理者で `/api/tuner/identity` がエラーにならない。団員の削除・同じIDの再作成で、その所有者が失効する（`tuner_owners.revoked_at`）
- [ ] マイグレーション019（メトロノームの練習要約）適用後、システム管理者で `/api/metronome/identity` がエラーにならない。団員の削除・同じIDの再作成で、メトロノームの記録（`metronome_sessions` など）も消える
- [ ] マイグレーション020・021（楽譜ライブラリ・ZIP途中再開）適用後、`sheet_zip_jobs.progress` が存在し、`/api/sheets/version` が一覧更新番号を返し、楽譜の登録・パート変更・削除のたびに番号が1つずつ増える。別インスタンスでも同じ番号になる
- [ ] 楽譜の新しいファイルは `sheets/v2/<組織ハッシュ>/<ファイルID>.pdf` に作られ、ZIPの一時領域 `sheet-zips/v1/` は24時間後の清掃で消える。認証なしの `/api/sheets/cloud/view/...` は案内ページ（401）になる

## 5. GCS_BUCKET / 権限

- [ ] `GCS_BUCKET` が本番バケットを指している
- [ ] Cloud Run サービスアカウントに必要権限がある
- [ ] 楽譜/録音の取得で 403/404 が頻発していない

## 6. 署名 URL 確認

- [ ] 署名 URL 生成 API が正常応答
- [ ] 生成 URL の有効期限が想定通り
- [ ] 期限切れ時に適切なエラーになる

## 7. アップロードサイズ制限

- [ ] Cloud Run 側のリクエストサイズ制限を確認した
- [ ] 大容量音源は GCS 直接アップロード導線を利用している
- [ ] アップロード失敗時に UI エラーメッセージが出る

## 8. ログ確認

- [ ] 起動時ログに異常がない
- [ ] `/api/health` アクセスログが確認できる
- [ ] 例外発生時にトレースが記録される
- [ ] 機密情報がログ出力されていない
- [ ] 診断APIアクセスが監査ログへ記録される（有効時）

## 9. バックアップ確認

- [ ] DB バックアップ取得状況を確認した
- [ ] GCS バケットの保護設定/ライフサイクルを確認した
- [ ] 復元手順が最新化されている

## 10. ロールバック確認

- [ ] Cloud Run のロールバック先リビジョンを確認した
- [ ] DB ロールバック方針を確認した
- [ ] チューナーの表（017）は前の版のアプリが参照しないため、アプリだけを戻せる。表を消す場合は履歴の削除になるため、バックアップ後に手順（`docs/TUNER_ADVANCED_IMPLEMENTATION_STATUS.md` 8章）で行う
- [ ] メトロノームの表（019）も前の版のアプリが参照しないため、アプリだけを戻せる。表を消す場合は記録の削除になるため、バックアップ後に手順（`docs/METRONOME_IMPLEMENTATION_STATUS.md` 8章）で行う
- [ ] 楽譜の追加表・列（020・021）も前の版のアプリは参照しないため、アプリだけを戻せる。ただし前の版は一覧全体の保存に戻る（同時操作で登録が消える問題が戻る）ため、戻した場合は楽譜の同時編集を控える
- [ ] 障害時連絡フローを確認した

## 11. 本番/検証環境の切り分け

- [ ] 本番と検証でプロジェクト/バケット/DB が分離されている
- [ ] 誤反映防止の命名規則を確認した
- [ ] 環境ごとの URL 一覧を更新した

## 実行コマンド例（手動確認）

```bash
uv run python -m compileall -q src/backend tests
uv run pytest -q
npm run check:frontend:syntax
npm run test:frontend
```

```bash
npm run test:e2e
```

## 備考

- iPhone 実機確認は [docs/MANUAL_DEVICE_QA_CHECKLIST.md](docs/MANUAL_DEVICE_QA_CHECKLIST.md) を参照する。
- 本番反映前の最終判定は [docs/PRODUCTION_RELEASE_CHECKLIST.md](docs/PRODUCTION_RELEASE_CHECKLIST.md) を使用する。

## JST日時対応の環境確認（2026-10-19）

実環境の読取確認は[計画書10.2/10.5節](JST_DATETIME_IMPLEMENTATION_PLAN.md)のQ01〜Q16を利用者が実施し、件数・設定値・有無だけを記録する。ローカルの試験DBの結果をTEST/本番の結果として転記しない。

隔離TESTでは、DB時計/接続TimeZone/列精度/旧期限/採番/旧ファイルの根拠を確認したうえで、GCSのcreate-onlyアップロード、記録したgenerationだけの削除、応答喪失、古いattemptの遅延アップロード、参照取得と回収の競合、回収失敗の再試行を確認する。現在のGCS保存先や秘密値は報告へ記載しない。

`migrate_reference_assets.py` のplan/マニフェスト照合、`migrate_base64_images.py` の既定ドライラン、`cleanup_portal_file_assets.py` のドライランを先に確認する。候補が1件という理由では旧参照を確定しない。実行は環境別の反映指示に従い、移行完了まではメンテナンスを維持する。ローカル実装段階では実環境の各操作は未実施。

## ボウイング指定ファイル

- [ ] 新しいコードの反映前に `035_bowing_creator_and_notifications.sql` を適用する。本番→テスト同期は、両環境への034と035の適用を確認してから実行する。
- [ ] Cloud Runのリクエストタイムアウトが、通知確定要求の最長待機時間（約160秒）より長いことを確認する。応答後の配信に必要なCPU割当も確認する。
- [ ] パート管理の Violin・Viola・Cello・Contrabass の名称を変更する場合は、ボウイング編集権限の対応表も更新する。
- [ ] 本番→テスト同期の実行中は、テスト環境で cleanup_sheet_storage.py を実行しない。
- [ ] 回収スクリプトの bowings.pending が 0 であることを確認する。残っていれば、再試行時刻以降に同じ環境・組織を指定して --execute で再実行する。
