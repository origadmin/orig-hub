#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""gen_locale_skeleton.py — BUG-1239：从 en-US 派生新语种骨架（翻译源=英语）。

策略（用户 2026-12-03 裁定「先加基础语种，以英语为基础，后续再加其他」）：
- 语言包 = en-US 全量 key 的副本，保证 check-i18n-keys.py key/占位符 1:1 通过；
- CORE 词表里的高频 UI 词用真实译文覆盖（导航/通用动作/设置），避免新语种一装上
  全是英文造成「换了个语言但没换」的观感；
- 其余 key 暂用英语值，文件头 `_skeleton` 标记待补（由人工/后续轮次翻译）。
  这是明确的中间态，不是终态：门禁只保证结构完整，不保证译文覆盖率。

用法：
  python scripts/gen_locale_skeleton.py            # 生成/刷新 10 个新语种骨架
  python scripts/gen_locale_skeleton.py --check    # 只报告 CORE 覆盖率，不写文件
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

LOCALES = Path(__file__).resolve().parent.parent / "tauri-shell" / "src" / "i18n" / "locales"
SOURCE = "en-US"

# 三组去重后新增的 10 个语种（existing: zh-CN / en-US）
NEW_LOCALES = [
    "ja-JP", "ko-KR", "zh-TW", "de-DE", "fr-FR",
    "es-ES", "ru-RU", "zh-HK", "th-TH", "vi-VN",
]

# 高频核心 UI 词：每个语种至少让首屏/导航/通用动作是本族语。
# key 必须在 en-US.json 中存在，否则会被门禁 check 4 判为 dangling（这里不新增 key）。
# 只使用 en-US.json 中确实存在的 key（key 表见脚本顶部注释；新增 key 会造成 dangling FAIL）。
CORE_KEYS = [
    "nav.download", "nav.media", "nav.settings", "nav.all", "nav.tg", "nav.completed",
    "common.cancel", "common.close", "common.refreshAll",
    "media.confirm", "media.save", "media.delete", "media.cancel", "media.loading",
    "settings.title", "settings.language", "settings.save",
]

CORE = {
    "ja-JP": ["ダウンロード", "メディアライブラリ", "設定", "すべて", "Telegram", "完了",
              "キャンセル", "閉じる", "更新", "確認", "保存", "削除", "キャンセル", "読み込み中…",
              "設定", "言語", "保存"],
    "ko-KR": ["다운로드", "미디어 라이브러리", "설정", "전체", "Telegram", "완료",
              "취소", "닫기", "새로고침", "확인", "저장", "삭제", "취소", "불러오는 중…",
              "설정", "언어", "저장"],
    "zh-TW": ["下載", "媒體庫", "設定", "全部", "Telegram", "已完成",
              "取消", "關閉", "重新整理", "確認", "儲存", "刪除", "取消", "載入中…",
              "設定", "語言", "儲存"],
    "de-DE": ["Downloads", "Mediathek", "Einstellungen", "Alle", "Telegram", "Abgeschlossen",
              "Abbrechen", "Schließen", "Aktualisieren", "Bestätigen", "Speichern", "Löschen", "Abbrechen", "Wird geladen…",
              "Einstellungen", "Sprache", "Speichern"],
    "fr-FR": ["Téléchargements", "Médiathèque", "Paramètres", "Tout", "Telegram", "Terminé",
              "Annuler", "Fermer", "Actualiser", "Confirmer", "Enregistrer", "Supprimer", "Annuler", "Chargement…",
              "Paramètres", "Langue", "Enregistrer"],
    "es-ES": ["Descargas", "Biblioteca", "Ajustes", "Todo", "Telegram", "Completado",
              "Cancelar", "Cerrar", "Actualizar", "Confirmar", "Guardar", "Eliminar", "Cancelar", "Cargando…",
              "Ajustes", "Idioma", "Guardar"],
    "ru-RU": ["Загрузки", "Медиатека", "Настройки", "Все", "Telegram", "Завершено",
              "Отмена", "Закрыть", "Обновить", "Подтвердить", "Сохранить", "Удалить", "Отмена", "Загрузка…",
              "Настройки", "Язык", "Сохранить"],
    "zh-HK": ["下載", "媒體庫", "設定", "全部", "Telegram", "已完成",
              "取消", "關閉", "重新整理", "確認", "儲存", "刪除", "取消", "載入中…",
              "設定", "語言", "儲存"],
    "th-TH": ["ดาวน์โหลด", "คลังสื่อ", "การตั้งค่า", "ทั้งหมด", "Telegram", "เสร็จแล้ว",
              "ยกเลิก", "ปิด", "รีเฟรช", "ยืนยัน", "บันทึก", "ลบ", "ยกเลิก", "กำลังโหลด…",
              "การตั้งค่า", "ภาษา", "บันทึก"],
    "vi-VN": ["Tải xuống", "Thư viện phương tiện", "Cài đặt", "Tất cả", "Telegram", "Hoàn tất",
              "Hủy", "Đóng", "Làm mới", "Xác nhận", "Lưu", "Xóa", "Hủy", "Đang tải…",
              "Cài đặt", "Ngôn ngữ", "Lưu"],
}
# 把 CORE 从「key->译文」压成按 CORE_KEYS 顺序对齐的 list->dict，便于上面紧凑书写。
CORE = {loc: dict(zip(CORE_KEYS, words)) for loc, words in CORE.items()}


def main() -> int:
    check_only = "--check" in sys.argv
    src = json.loads((LOCALES / f"{SOURCE}.json").read_text(encoding="utf-8"))
    missing_keys = {k for words in CORE.values() for k in words if k not in src}
    if missing_keys:
        print("[FAIL] CORE 含 en-US 不存在的 key（会造成 dangling）：", sorted(missing_keys))
        return 1
    print(f"en-US keys={len(src)}; new locales={len(NEW_LOCALES)}")
    for loc in NEW_LOCALES:
        words = CORE.get(loc, {})
        covered = len(words)
        if check_only:
            print(f"  {loc}: CORE {covered}/{len(next(iter(CORE.values())))} translated")
            continue
        out = dict(src)
        out.update(words)
        (LOCALES / f"{loc}.json").write_text(
            json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        print(f"  wrote {loc}.json ({len(out)} keys, {covered} core translated)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
