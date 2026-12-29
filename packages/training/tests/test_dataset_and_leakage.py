from __future__ import annotations

import json
import subprocess
from pathlib import Path

from deskqa_train.apps.catalog import BUG_CATEGORIES, RESOLUTIONS, TEMPLATES, THEMES
from deskqa_train.generate_dataset import find_repo_root
from deskqa_train.schemas import GroundingAction, VisualBugTriage


def _read_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    return [
        json.loads(line)
        for line in path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]


def test_generated_trajectories_coverage_and_previews() -> None:
    root = find_repo_root()
    traj_path = root / "datasets" / "generated" / "trajectories.jsonl"
    assert traj_path.exists(), f"Missing {traj_path}"
    rows = _read_jsonl(traj_path)

    sh_rows = [r for r in rows if r["task_type"] == "self_heal"]
    vb_rows = [r for r in rows if r["task_type"] == "visual_bug"]

    assert len(rows) >= 64
    assert len(sh_rows) >= 32
    assert len(vb_rows) >= 32

    # 100% oracle pass rate
    assert all(r["oracle_reward"] == 1.0 for r in rows)

    # All 16 (template_id, theme_id) pairs covered
    expected_pairs = {(t, th) for t in TEMPLATES for th in THEMES}
    sh_pairs = {(r["template_id"], r["theme_id"]) for r in sh_rows}
    vb_pairs = {(r["template_id"], r["theme_id"]) for r in vb_rows}
    assert sh_pairs == expected_pairs
    assert vb_pairs == expected_pairs

    # Multiple resolutions & all bug categories covered
    sh_resolutions = {(r["width"], r["height"]) for r in sh_rows}
    assert len(sh_resolutions) == len(RESOLUTIONS)

    vb_cats = {r["visual_bug_triage"]["bug_category"] for r in vb_rows}
    assert vb_cats == set(BUG_CATEGORIES)

    clean_count = sum(1 for r in vb_rows if not r["visual_bug_triage"]["has_bug"])
    buggy_count = sum(1 for r in vb_rows if r["visual_bug_triage"]["has_bug"])
    assert clean_count == buggy_count

    # Preview PNGs exist
    preview_dir = root / "artifacts" / "dataset-preview"
    assert (preview_dir / "preview_self_heal.png").exists()
    assert (preview_dir / "preview_visual_bug.png").exists()


def test_ood_split_zero_leakage_and_absolute_images() -> None:
    root = find_repo_root()
    splits_dir = root / "datasets" / "splits"

    train_rows = _read_jsonl(splits_dir / "train.jsonl")
    val_rows = _read_jsonl(splits_dir / "val.jsonl")
    valid_rows = _read_jsonl(splits_dir / "valid.jsonl")
    test_ood_rows = _read_jsonl(splits_dir / "test_ood.jsonl")

    assert len(train_rows) > 0
    assert len(val_rows) > 0
    assert val_rows == valid_rows
    assert len(test_ood_rows) > 0

    for split_rows in (train_rows, val_rows, test_ood_rows):
        for row in split_rows:
            assert isinstance(row.get("images"), list) and len(row["images"]) == 1
            img_path = Path(row["images"][0])
            assert img_path.is_absolute(), f"Image path must be absolute: {img_path}"
            assert img_path.exists(), f"Missing image file: {img_path}"
            msgs = row.get("messages")
            assert isinstance(msgs, list) and len(msgs) == 3
            assert [m["role"] for m in msgs] == ["system", "user", "assistant"]

    train_meta = _read_jsonl(splits_dir / "train.meta.jsonl")
    val_meta = _read_jsonl(splits_dir / "val.meta.jsonl")
    test_ood_meta = _read_jsonl(splits_dir / "test_ood.meta.jsonl")

    train_pairs = {(r["template_id"], r["theme_id"]) for r in train_meta}
    val_pairs = {(r["template_id"], r["theme_id"]) for r in val_meta}
    test_pairs = {(r["template_id"], r["theme_id"]) for r in test_ood_meta}

    assert len(val_pairs) == 2
    assert len(test_pairs) == 2
    assert not (train_pairs & val_pairs), "Train/Val OOD pair leakage!"
    assert not (train_pairs & test_pairs), "Train/Test_OOD pair leakage!"
    assert not (val_pairs & test_pairs), "Val/Test_OOD pair leakage!"

    # Ensure both tasks and balanced clean/buggy appear in val and test_ood
    for meta_rows in (val_meta, test_ood_meta):
        types = {r["task_type"] for r in meta_rows}
        assert types == {"self_heal", "visual_bug"}
        vb = [r for r in meta_rows if r["task_type"] == "visual_bug"]
        assert any(not r["truth"]["has_bug"] for r in vb)
        assert any(r["truth"]["has_bug"] for r in vb)


def test_pydantic_and_zod_cross_validation_on_splits() -> None:
    root = find_repo_root()
    splits_dir = root / "datasets" / "splits"
    core_dist = root / "packages" / "core" / "dist" / "index.js"
    assert core_dist.exists(), f"Expected built @deskqa/core at {core_dist}"

    payloads_for_zod: list[dict] = []
    for split_name in ("train", "val", "test_ood"):
        meta_rows = _read_jsonl(splits_dir / f"{split_name}.meta.jsonl")
        for row in meta_rows:
            assistant_json = row["messages"][-1]["content"]
            parsed = json.loads(assistant_json)
            if row["task_type"] == "self_heal":
                GroundingAction.model_validate(parsed)
            else:
                VisualBugTriage.model_validate(parsed)
            payloads_for_zod.append({"task_type": row["task_type"], "payload": parsed})

    node_script = (
        f"import {{ GroundingActionSchema, VisualBugTriageSchema }} from {json.dumps(str(core_dist))};\n"
        "import fs from 'node:fs';\n"
        "const items = JSON.parse(fs.readFileSync(0, 'utf8'));\n"
        "for (const item of items) {\n"
        "  if (item.task_type === 'self_heal') GroundingActionSchema.parse(item.payload);\n"
        "  else if (item.task_type === 'visual_bug') VisualBugTriageSchema.parse(item.payload);\n"
        "  else throw new Error('Unknown task_type: ' + item.task_type);\n"
        "}\n"
        "console.log(JSON.stringify({ validated: items.length }));\n"
    )

    proc = subprocess.run(
        ["node", "--input-type=module", "-e", node_script],
        input=json.dumps(payloads_for_zod),
        text=True,
        capture_output=True,
        check=False,
    )
    assert proc.returncode == 0, f"Zod cross-validation failed: {proc.stderr}\n{proc.stdout}"
    res = json.loads(proc.stdout.strip())
    assert res["validated"] == len(payloads_for_zod)


def test_no_hardcoded_fixture_strings_in_training_package() -> None:
    root = find_repo_root()
    pkg_dir = root / "packages" / "training"
    forbidden = (
        "noteflow",
        "New Note",
        "Create Note",
        "Export PDF",
        "q4-plan.pdf",
        "Export Failed: Disk Error",
    )
    for path in list((pkg_dir / "src").rglob("*.py")) + list((pkg_dir / "tests").rglob("*.py")):
        if path.name == "test_dataset_and_leakage.py":
            continue
        text = path.read_text(encoding="utf-8")
        for term in forbidden:
            assert term.lower() not in text.lower(), f"Forbidden fixture term {term!r} found in {path}"
